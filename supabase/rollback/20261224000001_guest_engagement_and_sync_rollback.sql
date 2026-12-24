-- Rolls back 20261224000001. Restores the narrower funnel whitelist from
-- 20261222000001 and drops only objects this migration created.
-- (Funnel rows already written with the new event names stay; they are
-- anonymous counters and harmless.)
drop function if exists public.admin_engagement_summary(int);
drop function if exists public.merge_my_devotional_state(text[], text[]);
drop table if exists public.user_devotional_state;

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
  if p_detail is not null and p_detail !~ '^[a-z0-9_]{1,40}$' then
    p_detail := null;
  end if;
  insert into public.funnel_events (event, session_id, platform, detail)
  values (p_event, p_session, p_platform, p_detail);
end;
$$;
revoke all on function public.log_funnel_event(text, text, text, text) from public;
grant execute on function public.log_funnel_event(text, text, text, text) to anon, authenticated;
