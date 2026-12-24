-- Dinner with Jesus -- guest engagement analytics and optional account sync
-- Date: 2026-12-24
-- Status: NOT APPLIED TO PRODUCTION. Additive and idempotent. Requires
-- 20261222000001 (funnel_events, log_funnel_event, admin_* functions).
-- Rollback: supabase/rollback/20261224000001_guest_engagement_and_sync_rollback.sql
--
-- 1. log_funnel_event: widened whitelist (guest dinner, topic, explore,
--    join, magic-link events). Same validation as before: nothing
--    free-form can be stored; `detail` stays a short [a-z0-9_] machine code.
-- 2. user_devotional_state + merge_my_devotional_state(): optional account
--    sync of favorite / completed DINNER IDS ONLY (no prayer, journal or
--    conversation content). Union merge, so it is idempotent and never
--    creates duplicates. Caller's own row only (auth.uid()).
-- 3. admin_engagement_summary(days): ministry-engagement numbers for the
--    admin dashboard. is_admin()-gated, aggregates only.
--
-- Existing tables, policies, users and the dinner library are untouched.
--
-- 2026-12-24 reconciliation: the admin gate reads `public.is_admin() is
-- distinct from true` (fail closed), matching what was applied in production.

-- ------------------------------------------------------------
-- 1. widened funnel whitelist
-- ------------------------------------------------------------
create or replace function public.log_funnel_event(
  p_event text, p_session text, p_platform text default null, p_detail text default null
) returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_event is null or p_event not in (
    'landing_view','app_entry','signup_start','signup_submit','signup_ok',
    'signup_duplicate','signup_error','confirm_resend','login_ok','login_error',
    'login_unconfirmed','onboarding_complete','first_dinner',
    'come_view','come_verse_read','come_prayer_done','come_cta_click',
    'guest_dinner_started','guest_dinner_completed','guest_returning','guest_topic',
    'explore_view','join_view','magic_link_sent','magic_link_error'
  ) then
    return;
  end if;
  if p_session is null or p_session !~ '^[A-Za-z0-9-]{8,64}$' then
    return;
  end if;
  if p_platform is not null and p_platform not in ('web','ios','android') then
    p_platform := null;
  end if;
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
-- 2. optional account sync of favorites / progress (ids only)
-- ------------------------------------------------------------
create table if not exists public.user_devotional_state (
  user_id uuid primary key references auth.users(id) on delete cascade,
  favorites text[] not null default '{}',
  completed text[] not null default '{}',
  updated_at timestamptz not null default now()
);

-- RLS on, no policies, no grants: reachable only through the function below.
alter table public.user_devotional_state enable row level security;
revoke all on public.user_devotional_state from anon, authenticated;

create or replace function public.merge_my_devotional_state(p_favorites text[], p_completed text[])
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_fav text[];
  v_done text[];
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;

  -- Keep only well-formed dinner ids, capped, so this can't be used to
  -- store arbitrary text.
  select coalesce(array_agg(distinct x), '{}') into v_fav
  from unnest(coalesce(p_favorites, '{}')) x
  where x ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  select coalesce(array_agg(distinct x), '{}') into v_done
  from unnest(coalesce(p_completed, '{}')) x
  where x ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  v_fav := v_fav[1:500];
  v_done := v_done[1:500];

  insert into public.user_devotional_state as s (user_id, favorites, completed)
  values (v_uid, v_fav, v_done)
  on conflict (user_id) do update
    set favorites = (select coalesce(array_agg(distinct y), '{}') from unnest(s.favorites || excluded.favorites) y),
        completed = (select coalesce(array_agg(distinct y), '{}') from unnest(s.completed || excluded.completed) y),
        updated_at = now();

  return (select jsonb_build_object('favorites', to_jsonb(favorites), 'completed', to_jsonb(completed))
          from public.user_devotional_state where user_id = v_uid);
end;
$$;

revoke all on function public.merge_my_devotional_state(text[], text[]) from public, anon;
grant execute on function public.merge_my_devotional_state(text[], text[]) to authenticated;

-- ------------------------------------------------------------
-- 3. admin_engagement_summary
-- ------------------------------------------------------------
-- Guest numbers are ESTIMATES: a "session" is one browser tab session
-- (random id, no cookies, no identity), so one person on two devices
-- counts twice and a person who clears storage counts again. Account
-- numbers come from auth.users and are exact. The dashboard labels
-- the two differently.
create or replace function public.admin_engagement_summary(p_days int default 30)
returns jsonb
language plpgsql
security definer
set search_path = ''
stable
as $$
declare
  v_since timestamptz := now() - make_interval(days => greatest(1, least(coalesce(p_days, 30), 365)));
  v jsonb;
begin
  if public.is_admin() is distinct from true then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  select jsonb_build_object(
    'days', greatest(1, least(coalesce(p_days, 30), 365)),
    'guest_sessions', (select count(distinct session_id) from public.funnel_events
        where created_at >= v_since
          and event in ('come_view','guest_dinner_started','explore_view','join_view')),
    'guest_dinners_started', (select count(*) from public.funnel_events
        where created_at >= v_since and event = 'guest_dinner_started'),
    'guest_dinners_completed', (select count(*) from public.funnel_events
        where created_at >= v_since and event = 'guest_dinner_completed'),
    'guest_returning_sessions', (select count(distinct session_id) from public.funnel_events
        where created_at >= v_since and event = 'guest_returning'),
    -- Sessions that both experienced a guest dinner and then signed up or
    -- signed in during the same tab session.
    'guest_to_account_sessions', (select count(distinct a.session_id)
        from public.funnel_events a
        join public.funnel_events b on b.session_id = a.session_id and b.created_at >= a.created_at
        where a.created_at >= v_since
          and a.event = 'guest_dinner_started'
          and b.event in ('signup_ok','login_ok','magic_link_sent')),
    'top_topics', coalesce((select jsonb_agg(jsonb_build_object('topic', detail, 'count', n))
        from (select detail, count(*) n from public.funnel_events
              where created_at >= v_since and event = 'guest_topic' and detail is not null
              group by detail order by n desc limit 8) t), '[]'::jsonb),
    'failures', coalesce((select jsonb_agg(jsonb_build_object('event', event, 'detail', detail, 'count', n))
        from (select event, coalesce(detail, 'unspecified') detail, count(*) n from public.funnel_events
              where created_at >= v_since
                and event in ('signup_error','login_error','login_unconfirmed','magic_link_error')
              group by event, detail order by n desc limit 20) f), '[]'::jsonb),
    'member_dinners_started', (select count(*) from public.analytics
        where created_at >= v_since and event = 'verse_loaded'),
    'member_dinners_completed', (select count(*) from public.analytics
        where created_at >= v_since and event = 'prayer_completed'),
    'active_circles', (select count(distinct group_id) from public.group_verse
        where verse_date >= (current_date - 14))
  ) into v;
  return v;
end;
$$;

revoke all on function public.admin_engagement_summary(int) from public, anon;
grant execute on function public.admin_engagement_summary(int) to authenticated;
