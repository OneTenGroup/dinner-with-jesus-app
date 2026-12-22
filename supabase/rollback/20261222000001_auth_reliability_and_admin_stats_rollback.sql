-- Rolls back 20261222000001. Drops only objects that migration created.
-- funnel_events holds anonymous counters only; export first if wanted.
drop function if exists public.admin_funnel_summary(int);
drop function if exists public.log_funnel_event(text, text, text, text);
drop table if exists public.funnel_events;
drop function if exists public.admin_list_accounts(int, int);
drop function if exists public.admin_account_stats();
drop function if exists public.ensure_my_profile();
drop function if exists public.admin_group_member_counts();
drop function if exists public.admin_daily_active(int);
drop function if exists public.admin_event_counts(int);
