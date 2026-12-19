-- Security & rule tests. Run after auth_stub.sql + migrations. Any failure aborts (ON_ERROR_STOP).
\set ON_ERROR_STOP on
grant select, insert, update, delete on all tables in schema public to authenticated;
insert into auth.users values ('00000000-0000-0000-0000-00000000000a'), ('00000000-0000-0000-0000-00000000000b');

-- helper: expect a statement to fail
create function pg_temp.expect_fail(sql text, label text) returns void language plpgsql as $$
begin
  begin execute sql; exception when others then raise notice 'PASS (blocked): %', label; return; end;
  raise exception 'FAIL: % was allowed', label;
end $$;
grant execute on function pg_temp.expect_fail(text, text) to authenticated;

-- ── act as user A
set role authenticated;
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
set request.jwt.claim.role = 'authenticated';
insert into public.hikes (id, destination, started_at, planned_return_at)
  values ('11111111-0000-0000-0000-000000000001', 'Medeu', now() - interval '5 hours', now() - interval '1 hour');
insert into public.hikes (id, destination, started_at, planned_return_at)
  values ('11111111-0000-0000-0000-000000000002', 'Kok-Zhailau', now(), now() + interval '4 hours');
insert into public.location_points (id, hike_id, recorded_at, lat, lng, accuracy_m)
  values (gen_random_uuid(), '11111111-0000-0000-0000-000000000002', now(), 43.15, 77.05, 8);
insert into public.trusted_contacts (name, phone) values ('Ana', '+77011234567');
select pg_temp.expect_fail($$insert into public.trusted_contacts (name) values ('No channel')$$, 'contact without phone/telegram');
select pg_temp.expect_fail($$insert into public.trusted_contacts (name, phone) values ('Bad', '8701')$$, 'non-E.164 phone');
select pg_temp.expect_fail($$insert into public.hikes (id, destination, started_at, planned_return_at)
  values (gen_random_uuid(), 'X', now(), now() - interval '1 hour')$$, 'return before start');

-- RULE 02 on device side
insert into public.incidents (id, hike_id, source, peak_level, peak_score, reasons)
  values (gen_random_uuid(), '11111111-0000-0000-0000-000000000002', 'DEVICE', 'CRITICAL', 100, '{MANUAL_SOS}');
select pg_temp.expect_fail($$insert into public.incidents (id, hike_id, source, peak_level, peak_score)
  values (gen_random_uuid(), '11111111-0000-0000-0000-000000000002', 'DEVICE', 'HIGH', 70)$$, 'second incident for same hike');
select pg_temp.expect_fail($$insert into public.incidents (id, hike_id, source, peak_level, peak_score)
  values (gen_random_uuid(), '11111111-0000-0000-0000-000000000001', 'SERVER_OVERDUE', 'HIGH', 70)$$, 'device faking a server incident');
select pg_temp.expect_fail($$update public.incidents set contact_notified_at = now()$$, 'device claiming contact was notified');
select pg_temp.expect_fail($$select public.escalate_overdue_hikes()$$, 'user calling server escalation');

-- ── act as user B: must see nothing of A and cannot write into A's hike
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000b';
do $$ begin
  if (select count(*) from public.hikes) + (select count(*) from public.location_points)
     + (select count(*) from public.trusted_contacts) + (select count(*) from public.incidents) <> 0
  then raise exception 'FAIL: user B can read user A data'; end if;
  raise notice 'PASS: user B sees 0 rows of user A';
end $$;
select pg_temp.expect_fail($$insert into public.location_points (id, hike_id, recorded_at, lat, lng)
  values (gen_random_uuid(), '11111111-0000-0000-0000-000000000002', now(), 1, 1)$$, 'B writing GPS into A''s hike');
select pg_temp.expect_fail($$insert into public.hikes (id, user_id, destination, started_at, planned_return_at)
  values (gen_random_uuid(), '00000000-0000-0000-0000-00000000000a', 'spoof', now(), now() + interval '1 hour')$$, 'B creating hike as A');
update public.hikes set status = 'CANCELLED';  -- affects 0 rows under RLS
reset role;
do $$ begin
  if exists (select 1 from public.hikes where status = 'CANCELLED') then raise exception 'FAIL: B modified A hikes'; end if;
  raise notice 'PASS: B could not modify A hikes';
end $$;

-- ── server: overdue escalation (runs as owner, like pg_cron)
do $$ declare n int; begin
  select count(*) into n from public.escalate_overdue_hikes();
  if n <> 1 then raise exception 'FAIL: expected 1 overdue incident, got %', n; end if;
  select count(*) into n from public.escalate_overdue_hikes();
  if n <> 0 then raise exception 'FAIL: overdue escalation is not idempotent'; end if;
  raise notice 'PASS: server escalates the overdue hike exactly once';
end $$;

-- ── RULE 03 as user A
set role authenticated;
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
update public.incidents set status = 'RESOLVED', resolved_at = now() where hike_id = '11111111-0000-0000-0000-000000000002';
select pg_temp.expect_fail($$update public.incidents set status = 'OPEN', resolved_at = null
  where hike_id = '11111111-0000-0000-0000-000000000002'$$, 're-opening a resolved incident');
update public.hikes set status = 'COMPLETED', completed_at = now() where id = '11111111-0000-0000-0000-000000000001';
select pg_temp.expect_fail($$update public.hikes set status = 'ACTIVE', completed_at = null
  where id = '11111111-0000-0000-0000-000000000001'$$, 're-activating a completed hike');
delete from public.location_points;  -- no delete policy → 0 rows affected
reset role;
do $$ begin
  if not exists (select 1 from public.location_points) then raise exception 'FAIL: GPS history was deleted'; end if;
  raise notice 'PASS: GPS history is append-only';
end $$;
-- ── Telegram alerts (migration 20261128000000): the link and the delivery log are server-controlled
set role authenticated;
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
set request.jwt.claim.role = 'authenticated';
select pg_temp.expect_fail($$update public.trusted_contacts set telegram_chat_id = 42$$, 'user linking a Telegram chat');
select pg_temp.expect_fail($$update public.trusted_contacts set telegram_link_code = 'my-own-code'$$, 'user choosing a link code');
select pg_temp.expect_fail($$insert into public.trusted_contacts (name, phone, telegram_chat_id)
  values ('Spoof', '+77011234567', 42)$$, 'user inserting an already linked contact');
select pg_temp.expect_fail($$insert into public.notifications (incident_id, contact_id, kind)
  select i.id, c.id, 'ALERT' from public.incidents i, public.trusted_contacts c limit 1$$, 'user faking a delivery');
insert into public.trusted_contacts (name, phone) values ('Bek', '+77011234568');
reset role;
do $$ begin
  if exists (select 1 from public.trusted_contacts where telegram_link_code is null or char_length(telegram_link_code) < 32) then
    raise exception 'FAIL: every contact needs a long random link code';
  end if;
  if (select count(distinct telegram_link_code) from public.trusted_contacts) <> (select count(*) from public.trusted_contacts) then
    raise exception 'FAIL: link codes must be unique';
  end if;
  raise notice 'PASS: contacts get unique random Telegram link codes';
end $$;
set request.jwt.claim.role = 'service_role';
update public.trusted_contacts set telegram_chat_id = 42 where name = 'Ana';
insert into public.notifications (incident_id, contact_id, kind, attempts, sent_at)
  select i.id, c.id, 'ALERT', 1, now() from public.incidents i, public.trusted_contacts c where c.name = 'Ana' limit 1;
-- user B must not see A's notifications
set role authenticated;
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000b';
set request.jwt.claim.role = 'authenticated';
do $$ begin
  if (select count(*) from public.notifications) <> 0 then raise exception 'FAIL: user B can read A''s notifications'; end if;
  raise notice 'PASS: the server links chats and logs deliveries; other users see nothing';
end $$;
reset role;

-- ── SOS after the alert (migration 20261221000000): "notified" is cleared until the SOS update is sent
set role authenticated;
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
set request.jwt.claim.role = 'authenticated';
insert into public.hikes (id, destination, started_at, planned_return_at)
  values ('aaaaaaaa-0000-0000-0000-00000000005a', 'SOS test', now() - interval '5 hours', now() - interval '1 hour');
insert into public.incidents (id, hike_id, source, peak_level, peak_score, reasons)
  values ('aaaaaaaa-0000-0000-0000-00000000005b', 'aaaaaaaa-0000-0000-0000-00000000005a', 'DEVICE', 'HIGH', 70, array['RETURN_OVERDUE']);
reset role;
set request.jwt.claim.role = 'service_role';
update public.incidents set contact_notified_at = now() where id = 'aaaaaaaa-0000-0000-0000-00000000005b';
insert into public.notifications (incident_id, contact_id, kind, attempts, sent_at)
  select 'aaaaaaaa-0000-0000-0000-00000000005b', c.id, 'SOS', 1, now() from public.trusted_contacts c where c.name = 'Ana';
set role authenticated;
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
set request.jwt.claim.role = 'authenticated';
-- the phone adds SOS (it never touches contact_notified_at itself)
update public.incidents set reasons = array['RETURN_OVERDUE', 'MANUAL_SOS'], peak_level = 'CRITICAL', peak_score = 100
  where id = 'aaaaaaaa-0000-0000-0000-00000000005b';
do $$ begin
  if (select contact_notified_at from public.incidents where id = 'aaaaaaaa-0000-0000-0000-00000000005b') is not null then
    raise exception 'FAIL: SOS on a notified incident must clear contact_notified_at';
  end if;
  raise notice 'PASS: SOS after the alert clears "contact notified" until the SOS update is confirmed';
end $$;
select pg_temp.expect_fail($$update public.incidents set contact_notified_at = now() where id = 'aaaaaaaa-0000-0000-0000-00000000005b'$$,
  'user setting contact notified after SOS');
reset role;
set request.jwt.claim.role = 'service_role';
update public.incidents set contact_notified_at = now() where id = 'aaaaaaaa-0000-0000-0000-00000000005b';
update public.incidents set peak_score = 100 where id = 'aaaaaaaa-0000-0000-0000-00000000005b';
do $$ begin
  if (select contact_notified_at from public.incidents where id = 'aaaaaaaa-0000-0000-0000-00000000005b') is null then
    raise exception 'FAIL: later updates must keep the new contact_notified_at';
  end if;
  raise notice 'PASS: the server marks it notified again after the SOS update';
end $$;

-- ── GPS upload from the phone (src/data/pointUpload.ts): the same fix sent twice = one row, no error
set role authenticated;
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
set request.jwt.claim.role = 'authenticated';
insert into public.location_points (id, hike_id, recorded_at, lat, lng, accuracy_m)
  select '11111111-2222-3333-4444-555555555555', h.id, now(), 43.1, 77.0, 8 from public.hikes h limit 1
  on conflict (id) do nothing;
insert into public.location_points (id, hike_id, recorded_at, lat, lng, accuracy_m)
  select '11111111-2222-3333-4444-555555555555', h.id, now(), 43.1, 77.0, 8 from public.hikes h limit 1
  on conflict (id) do nothing;
do $$ begin
  if (select count(*) from public.location_points where id = '11111111-2222-3333-4444-555555555555') <> 1 then
    raise exception 'FAIL: a repeated GPS upload must keep exactly one row';
  end if;
  raise notice 'PASS: repeated GPS upload is idempotent for the owner';
end $$;
reset role;

-- ── GPS retention (migration 20261220000000): only the server deletes, and never active/open hikes
set role authenticated;
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
set request.jwt.claim.role = 'authenticated';
select pg_temp.expect_fail($$select public.purge_old_location_points()$$, 'user calling GPS retention');
reset role;
do $$
declare
  active_hike uuid; closed_hike uuid; open_inc_hike uuid; uid uuid := '00000000-0000-0000-0000-00000000000a';
  n bigint;
begin
  insert into public.hikes (id, user_id, destination, started_at, planned_return_at, status)
    values (gen_random_uuid(), uid, 'Old active', now() - interval '41 days', now() - interval '40 days', 'ACTIVE') returning id into active_hike;
  insert into public.hikes (id, user_id, destination, started_at, planned_return_at, status, completed_at)
    values (gen_random_uuid(), uid, 'Old closed', now() - interval '41 days', now() - interval '40 days', 'COMPLETED', now() - interval '40 days') returning id into closed_hike;
  -- The phone finished the hike while the server could not close the incident (e.g. offline).
  insert into public.hikes (id, user_id, destination, started_at, planned_return_at, status)
    values (gen_random_uuid(), uid, 'Old with open incident', now() - interval '41 days', now() - interval '40 days', 'ACTIVE') returning id into open_inc_hike;
  insert into public.incidents (id, hike_id, user_id, source, peak_level, peak_score)
    values (gen_random_uuid(), open_inc_hike, uid, 'DEVICE', 'HIGH', 70);
  update public.hikes set status = 'COMPLETED', completed_at = now() - interval '40 days' where id = open_inc_hike;
  insert into public.location_points (id, hike_id, user_id, recorded_at, lat, lng) values
    (gen_random_uuid(), active_hike,   uid, now() - interval '40 days', 43.1, 77.0),
    (gen_random_uuid(), closed_hike,   uid, now() - interval '40 days', 43.1, 77.0),
    (gen_random_uuid(), closed_hike,   uid, now() - interval '2 days',  43.1, 77.0),
    (gen_random_uuid(), open_inc_hike, uid, now() - interval '40 days', 43.1, 77.0);
  n := public.purge_old_location_points();
  if n <> 1 then raise exception 'FAIL: retention deleted % points, expected 1', n; end if;
  if (select count(*) from public.location_points where hike_id = closed_hike) <> 1 then
    raise exception 'FAIL: the recent point of a closed hike must stay';
  end if;
  if (select count(*) from public.location_points where hike_id in (active_hike, open_inc_hike)) <> 2 then
    raise exception 'FAIL: points of an active hike or an open incident must stay';
  end if;
  raise notice 'PASS: GPS retention deletes only old points of closed hikes without an open incident';
end $$;

\echo ALL DATABASE TESTS PASSED
