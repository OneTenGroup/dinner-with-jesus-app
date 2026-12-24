-- READ-ONLY. Safe to run in the Supabase SQL editor before or after the
-- migration. Counts and definitions only; selects no emails, names or content.

-- A. Account reconciliation
select
  (select count(*) from auth.users)                                                as registered,
  (select count(*) from auth.users where email_confirmed_at is not null)           as confirmed,
  (select count(*) from auth.users where email_confirmed_at is null)               as unconfirmed,
  (select count(*) from auth.users u where not exists
     (select 1 from public.profiles p where p.id = u.id))                          as missing_profiles,
  (select count(*) from public.profiles p where not exists
     (select 1 from auth.users u where u.id = p.id))                               as orphan_profiles,
  (select count(*) from public.profiles where onboarding_complete is true)         as onboarded,
  (select count(*) from auth.users where created_at >= now() - interval '7 days')  as new_7d,
  (select count(*) from auth.users where created_at >= now() - interval '30 days') as new_30d,
  (select count(*) from auth.users where created_at >= now() - interval '90 days') as new_90d,
  (select count(*) from auth.users where last_sign_in_at is null)                  as never_signed_in;

-- B. Unconfirmed accounts by age (are people waiting, or giving up?)
-- buckets: 0 = under 1h, 1 = 1-24h, 2 = 1-3d, 3 = 3-7d, 4 = 7-30d, 5 = over 30d
select width_bucket(extract(epoch from (now() - created_at)) / 3600, array[1,24,72,168,720]) as age_bucket,
       count(*)
from auth.users where email_confirmed_at is null group by 1 order by 1;

-- C. Triggers on auth.users (is a profile-creation trigger present and enabled?)
select t.tgname, t.tgenabled, p.proname as function_name
from pg_trigger t
join pg_class c on c.oid = t.tgrelid
join pg_namespace cn on cn.oid = c.relnamespace
join pg_proc p on p.oid = t.tgfoid
where cn.nspname = 'auth' and c.relname = 'users' and not t.tgisinternal;

-- D. Body of every function used by a trigger on auth.users. Review for
-- exception swallowing and for which profiles columns it fills; a
-- failing trigger BLOCKS signup with "Database error saving new user".
select p.proname, pg_get_functiondef(p.oid) as definition
from pg_proc p
where p.oid in (
  select t.tgfoid from pg_trigger t
  join pg_class c on c.oid = t.tgrelid
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'auth' and c.relname = 'users' and not t.tgisinternal
);

-- E. profiles columns, nullability, defaults (can the trigger's insert
-- satisfy every NOT NULL column?)
select column_name, data_type, is_nullable, column_default
from information_schema.columns
where table_schema = 'public' and table_name = 'profiles'
order by ordinal_position;

-- F. RLS policies on profiles
select policyname, cmd, roles, qual, with_check
from pg_policies where schemaname = 'public' and tablename = 'profiles';

-- G. Every admin gate in production must fail closed (expect 0 rows without
-- "is distinct from" in the definition).
select p.proname
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in ('admin_account_stats','admin_list_accounts','admin_event_counts','admin_daily_active',
                    'admin_group_member_counts','admin_funnel_summary','admin_engagement_summary')
  and pg_get_functiondef(p.oid) !~* 'is_admin\(\)\s+is\s+distinct\s+from\s+true';

-- H. Where did accounts go? Read-only audit trail of deletions (no emails).
select date_trunc('day', created_at) as day, payload->>'action' as action, count(*)
from auth.audit_log_entries
where payload->>'action' in ('user_deleted','user_signedup','user_repeated_signup','user_invited')
group by 1, 2 order by 1 desc, 2 limit 60;
