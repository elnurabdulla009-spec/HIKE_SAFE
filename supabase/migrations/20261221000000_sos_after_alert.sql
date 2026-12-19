-- HIKE SAFE — an SOS is never silent (fix for the Telegram alerts of 20261128000000).
--
-- Before: if the contact already got the overdue alert, a later SOS on the same incident (RULE 02:
-- one hike, one incident) was not sent, and the app kept saying "contact notified".
-- Now:
--   1. notifications.kind may be 'SOS': the urgent update a contact gets when SOS comes after the alert.
--   2. When MANUAL_SOS is added to an incident whose contact was already notified, contact_notified_at
--      is cleared, so the app says "notified" again only after the SOS update is confirmed (RULE 04).
--      The notify-contacts job sets it again after Telegram confirms.

alter table public.notifications drop constraint notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind in ('ALERT', 'SOS', 'RESOLVED'));

create function public.sos_needs_new_notice() returns trigger
language plpgsql set search_path = '' as $$
begin
  if 'MANUAL_SOS' = any (new.reasons) and not ('MANUAL_SOS' = any (old.reasons))
     and old.contact_notified_at is not null then
    new.contact_notified_at := null;
  end if;
  return new;
end $$;

-- Name sorts after "incidents_guard", so it runs after the guard (which forbids the phone to change
-- contact_notified_at): the guard sees an unchanged value, then this server-side rule clears it.
create trigger incidents_sos_renotify before update on public.incidents
  for each row execute function public.sos_needs_new_notice();
