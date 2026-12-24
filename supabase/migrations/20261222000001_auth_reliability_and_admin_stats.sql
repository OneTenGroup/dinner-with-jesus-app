-- Dinner with Jesus -- auth reliability, accurate admin stats, anonymous funnel
-- Date: 2026-12-22
-- Status: NOT APPLIED TO PRODUCTION. Additive and idempotent. Rollback:
--   supabase/rollback/20261222000001_auth_reliability_and_admin_stats_rollback.sql
--
-- WHAT THIS DOES
--  1. ensure_my_profile(): lets a signed-in user whose profile row is
--     missing create THEIR OWN row. auth.uid() is the only identity
--     source; no parameter names a user, no role/admin column is set.
--  2. admin_account_stats(): server-side counts from auth.users and
--     profiles, gated by is_admin(). Returns numbers only, never rows.
--  3. admin_list_accounts(limit, offset): paginated, is_admin()-gated.
--  4. funnel_events + log_funnel_event(): anonymous, whitelist-only
--     funnel counters. No free text, no user id, no email.
--  5. admin_funnel_summary(days): is_admin()-gated aggregate.
--
-- WHAT IT DOES NOT DO
--  * Does not touch existing RLS policies, existing rows, or the
--    dinner library. Does not alter profiles or auth.users.
--  * The profile-creation trigger on auth.users is NOT recreated here:
--    it was created by hand in production and its definition has not
--    been inspected. See supabase/verification for the read-only check.
--
-- 2026-12-24 reconciliation: every admin gate below reads `public.is_admin() is
-- distinct from true` (fail closed). The first draft used `not public.is_admin()`,
-- which lets a NULL result through. Production was patched to the fail-closed
-- form at apply time; this file now matches what is deployed.

-- ------------------------------------------------------------
-- 1. ensure_my_profile
-- ------------------------------------------------------------
create or replace function public.ensure_my_profile()
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_email text;
  v_name text;
  v_rows int := 0;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;

  if exists (select 1 from public.profiles where id = v_uid) then
    return false;
  end if;

  select u.email, nullif(trim(u.raw_user_meta_data ->> 'name'), '')
    into v_email, v_name
  from auth.users u where u.id = v_uid;

  insert into public.profiles (id, email, name)
  values (v_uid, v_email, coalesce(v_name, split_part(coalesce(v_email, ''), '@', 1)))
  on conflict (id) do nothing;
  get diagnostics v_rows = row_count;
  return v_rows > 0;
end;
$$;

revoke all on function public.ensure_my_profile() from public, anon;
grant execute on function public.ensure_my_profile() to authenticated;

-- ------------------------------------------------------------
-- 2. admin_account_stats
-- ------------------------------------------------------------
create or replace function public.admin_account_stats()
returns jsonb
language plpgsql
security definer
set search_path = ''
stable
as $$
declare
  v jsonb;
begin
  if public.is_admin() is distinct from true then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  select jsonb_build_object(
    'registered',        (select count(*) from auth.users),
    'confirmed',         (select count(*) from auth.users where email_confirmed_at is not null),
    'pending',           (select count(*) from auth.users where email_confirmed_at is null),
    'missing_profiles',  (select count(*) from auth.users u
                           where not exists (select 1 from public.profiles p where p.id = u.id)),
    'profiles',          (select count(*) from public.profiles),
    'onboarded',         (select count(*) from public.profiles where onboarding_complete is true),
    'new_7d',            (select count(*) from auth.users where created_at >= now() - interval '7 days'),
    'new_30d',           (select count(*) from auth.users where created_at >= now() - interval '30 days'),
    'new_90d',           (select count(*) from auth.users where created_at >= now() - interval '90 days'),
    'active_7d',         (select count(distinct user_id) from public.analytics
                           where created_at >= now() - interval '7 days'),
    'active_today',      (select count(distinct user_id) from public.analytics
                           where created_at >= date_trunc('day', now())),
    'circles',           (select count(*) from public.groups),
    -- A completed dinner is one 'prayer_completed' analytics event: the
    -- last step of the Table flow. Definition is documented in the docs.
    'completed_dinners', (select count(*) from public.analytics where event = 'prayer_completed'),
    'conversations',     (select count(*) from public.analytics where event = 'discussion_marked')
  ) into v;
  return v;
end;
$$;

revoke all on function public.admin_account_stats() from public, anon;
grant execute on function public.admin_account_stats() to authenticated;

-- ------------------------------------------------------------
-- 3. admin_list_accounts
-- ------------------------------------------------------------
create or replace function public.admin_list_accounts(p_limit int default 50, p_offset int default 0)
returns table (
  id uuid,
  email text,
  name text,
  created_at timestamptz,
  confirmed boolean,
  has_profile boolean,
  onboarding_complete boolean,
  group_id uuid,
  group_name text,
  last_seen timestamptz,
  total_count bigint
)
language plpgsql
security definer
set search_path = ''
stable
as $$
begin
  if public.is_admin() is distinct from true then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  return query
  select u.id,
         u.email::text,
         p.name::text,
         u.created_at,
         (u.email_confirmed_at is not null),
         (p.id is not null),
         coalesce(p.onboarding_complete, false),
         p.group_id,
         g.name::text,
         (select max(a.created_at) from public.analytics a where a.user_id = u.id),
         count(*) over ()
  from auth.users u
  left join public.profiles p on p.id = u.id
  left join public.groups g on g.id = p.group_id
  order by u.created_at desc
  limit greatest(1, least(coalesce(p_limit, 50), 200))
  offset greatest(0, coalesce(p_offset, 0));
end;
$$;

revoke all on function public.admin_list_accounts(int, int) from public, anon;
grant execute on function public.admin_list_accounts(int, int) to authenticated;

-- ------------------------------------------------------------
-- 3b. aggregates that replace the client-side 500-row calculations
-- ------------------------------------------------------------
create or replace function public.admin_event_counts(p_days int default 90)
returns table (event text, events bigint)
language plpgsql security definer set search_path = '' stable
as $$
begin
  if public.is_admin() is distinct from true then raise exception 'forbidden' using errcode = '42501'; end if;
  return query
  select a.event::text, count(*)
  from public.analytics a
  where a.created_at >= now() - make_interval(days => greatest(1, least(coalesce(p_days, 90), 3650)))
  group by a.event order by count(*) desc;
end;
$$;
revoke all on function public.admin_event_counts(int) from public, anon;
grant execute on function public.admin_event_counts(int) to authenticated;

create or replace function public.admin_daily_active(p_days int default 7)
returns table (day date, active_users bigint)
language plpgsql security definer set search_path = '' stable
as $$
begin
  if public.is_admin() is distinct from true then raise exception 'forbidden' using errcode = '42501'; end if;
  return query
  select d::date, count(distinct a.user_id)
  from generate_series(
         (now()::date - (greatest(1, least(coalesce(p_days, 7), 90)) - 1)), now()::date, interval '1 day') d
  left join public.analytics a on a.created_at::date = d::date
  group by d order by d;
end;
$$;
revoke all on function public.admin_daily_active(int) from public, anon;
grant execute on function public.admin_daily_active(int) to authenticated;

create or replace function public.admin_group_member_counts()
returns table (group_id uuid, member_count bigint, owner_name text)
language plpgsql security definer set search_path = '' stable
as $$
begin
  if public.is_admin() is distinct from true then raise exception 'forbidden' using errcode = '42501'; end if;
  return query
  select g.id,
         (select count(*) from public.profiles p where p.group_id = g.id),
         (select o.name::text from public.profiles o where o.id = g.owner_id)
  from public.groups g;
end;
$$;
revoke all on function public.admin_group_member_counts() from public, anon;
grant execute on function public.admin_group_member_counts() to authenticated;

-- ------------------------------------------------------------
-- 4. anonymous funnel
-- ------------------------------------------------------------
create table if not exists public.funnel_events (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  event text not null,
  session_id text not null,
  platform text,
  detail text
);

-- RLS on and no policies: no direct access for anon/authenticated.
-- Writes go only through log_funnel_event().
alter table public.funnel_events enable row level security;
revoke all on public.funnel_events from anon, authenticated;

create or replace function public.log_funnel_event(
  p_event text, p_session text, p_platform text default null, p_detail text default null
) returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Whitelist: arbitrary strings can never be stored, so prayer/journal
  -- text, emails, or credentials cannot be smuggled in through here.
  if p_event is null or p_event not in (
    'landing_view','app_entry','signup_start','signup_submit','signup_ok',
    'signup_duplicate','signup_error','confirm_resend','login_ok','login_error',
    'login_unconfirmed','onboarding_complete','first_dinner',
    'come_view','come_verse_read','come_prayer_done','come_cta_click'
  ) then
    return;
  end if;
  if p_session is null or p_session !~ '^[A-Za-z0-9-]{8,64}$' then
    return;
  end if;
  if p_platform is not null and p_platform not in ('web','ios','android') then
    p_platform := null;
  end if;
  -- detail is a short machine code (e.g. an auth error code), never free text.
  if p_detail is not null and p_detail !~ '^[a-z0-9_]{1,40}$' then
    p_detail := null;
  end if;

  insert into public.funnel_events (event, session_id, platform, detail)
  values (p_event, p_session, p_platform, p_detail);
end;
$$;

revoke all on function public.log_funnel_event(text, text, text, text) from public;
grant execute on function public.log_funnel_event(text, text, text, text) to anon, authenticated;

-- ------------------------------------------------------------
-- 5. admin_funnel_summary
-- ------------------------------------------------------------
create or replace function public.admin_funnel_summary(p_days int default 30)
returns table (event text, events bigint, sessions bigint)
language plpgsql
security definer
set search_path = ''
stable
as $$
begin
  if public.is_admin() is distinct from true then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  return query
  select f.event, count(*), count(distinct f.session_id)
  from public.funnel_events f
  where f.created_at >= now() - make_interval(days => greatest(1, least(coalesce(p_days, 30), 365)))
  group by f.event
  order by count(*) desc;
end;
$$;

revoke all on function public.admin_funnel_summary(int) from public, anon;
grant execute on function public.admin_funnel_summary(int) to authenticated;
