-- Dinner with Jesus -- remove a user's analytics events when their account is deleted
-- Date: 2026-12-24
-- Status: NOT APPLIED. Additive and idempotent. Rollback:
--   supabase/rollback/20261224000002_delete_analytics_with_account_rollback.sql
--
-- WHY
-- delete_own_account() deletes auth.users, which cascades to profiles, notes,
-- verse_history and user_devotional_state. public.analytics rows carry
-- user_id and are not guaranteed to be covered by a foreign-key cascade, so
-- an account deletion could leave behind pseudonymous usage rows. The App
-- Store (5.1.1(v)) and Google Play (account deletion + data deletion)
-- policies, and our own privacy policy, say account deletion removes data
-- associated with the account.
--
-- HOW
-- An AFTER DELETE trigger on public.profiles (which every account deletion
-- reaches, whether through delete_own_account(), the dashboard, or an admin)
-- deletes that user's analytics rows. It touches only rows where
-- user_id = the deleted profile's id. Nothing else changes.

create or replace function public.delete_analytics_for_deleted_profile()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.analytics where user_id = old.id;
  return old;
end;
$$;

revoke all on function public.delete_analytics_for_deleted_profile() from public, anon, authenticated;

drop trigger if exists delete_analytics_with_profile on public.profiles;
create trigger delete_analytics_with_profile
  after delete on public.profiles
  for each row execute function public.delete_analytics_for_deleted_profile();
