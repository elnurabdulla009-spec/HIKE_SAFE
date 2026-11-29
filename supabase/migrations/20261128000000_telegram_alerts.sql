-- HIKE SAFE — Telegram alerts for trusted contacts (stage 5, minimal version).
--
-- Flow:
--   1. Every contact gets a secret link code. The app shows t.me/<bot>?start=<code>.
--   2. The contact opens it and taps Start → Edge Function `telegram-webhook` stores their chat id.
--   3. Every minute pg_cron calls Edge Function `notify-contacts`: it sends each OPEN incident to the
--      connected contacts once, then sets incidents.contact_notified_at (RULE 04: only the server does).
--   4. When the incident is RESOLVED ("I'm back safe"), notified contacts get a short "back safe" message.
-- Both functions run with the service role. The phone can never link a chat or write notifications.

-- ───────────────────────── link codes ─────────────────────────
alter table public.trusted_contacts
  add column telegram_link_code text not null unique default replace(gen_random_uuid()::text, '-', '');

-- The Telegram link is server-controlled: a user may not attach someone else's chat to their contact
-- or pick a link code. (RLS already limits users to their own contacts.)
create function public.guard_contact() returns trigger
language plpgsql set search_path = '' as $$
begin
  if auth.role() is distinct from 'service_role' then
    if tg_op = 'INSERT' then
      if new.telegram_chat_id is not null then
        raise exception 'telegram_chat_id is server-controlled';
      end if;
      new.telegram_link_code := replace(gen_random_uuid()::text, '-', '');  -- never trust a client value
    elsif new.telegram_chat_id is distinct from old.telegram_chat_id
       or new.telegram_link_code is distinct from old.telegram_link_code then
      raise exception 'the Telegram link of a contact is server-controlled';
    end if;
  end if;
  return new;
end $$;

create trigger trusted_contacts_guard before insert or update on public.trusted_contacts
  for each row execute function public.guard_contact();

-- ───────────────────────── delivery log ─────────────────────────
-- One row per (incident, contact, kind): this makes sending idempotent even if the cron job runs twice.
create table public.notifications (
  incident_id uuid not null references public.incidents (id) on delete cascade,
  contact_id  uuid not null references public.trusted_contacts (id) on delete cascade,
  kind        text not null check (kind in ('ALERT', 'RESOLVED')),
  channel     text not null default 'TELEGRAM' check (channel in ('TELEGRAM')),
  attempts    smallint not null default 0 check (attempts >= 0),
  sent_at     timestamptz,             -- set only after Telegram confirmed the message
  last_error  text,
  updated_at  timestamptz not null default now(),
  primary key (incident_id, contact_id, kind)
);

alter table public.notifications enable row level security;

-- The hiker may SEE what was delivered for their own incidents (e.g. "Aigerim got it at 14:05").
create policy "read own notifications" on public.notifications for select to authenticated
  using (exists (select 1 from public.incidents i where i.id = incident_id and i.user_id = (select auth.uid())));
-- No insert / update / delete policies: only the server (service role) writes this table.

-- ───────────────────────── privileges (least privilege) ─────────────────────────
grant select on public.notifications to authenticated;

-- The Edge Functions use the service role through the Data API.
grant usage on schema public to service_role;
grant select, update                  on public.trusted_contacts, public.incidents              to service_role;
grant select                          on public.hikes, public.location_points, public.profiles  to service_role;
grant select, insert, update          on public.notifications                                    to service_role;
