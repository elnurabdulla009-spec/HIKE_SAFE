-- GPS retention (privacy): location history is sensitive, so the server keeps it only as long as it
-- can help a search. Points older than 30 days are deleted, EXCEPT while the hike is still ACTIVE or
-- its incident is still OPEN (then they may be needed to find someone). The same 30 days are used on
-- the phone (src/domain/retention.ts). Run daily by pg_cron (see README "GPS retention").
create function public.purge_old_location_points(keep interval default interval '30 days')
returns bigint
language sql security definer set search_path = '' as $$
  with gone as (
    delete from public.location_points p
    where p.recorded_at < now() - keep
      and not exists (select 1 from public.hikes h where h.id = p.hike_id and h.status = 'ACTIVE')
      and not exists (select 1 from public.incidents i where i.hike_id = p.hike_id and i.status = 'OPEN')
    returning 1
  )
  select count(*) from gone;
$$;

-- Only the server (pg_cron, as the owner) may run it: users keep append-only GPS history.
revoke all on function public.purge_old_location_points(interval) from public, anon, authenticated;
