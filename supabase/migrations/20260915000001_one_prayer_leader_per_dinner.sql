-- Dinner with Jesus — one prayer leader per dinner
-- Date: 2026-09-15
--
-- NOT YET APPLIED TO PRODUCTION when this file was written.
--
-- ============================================================
-- WHY: THE PRODUCT MODEL WAS WRONG
-- ============================================================
-- 20260912000001 built a reliable state machine for the wrong feature.
-- It rotated EVERY member through a prayer turn within a single dinner
-- and called the night complete once all of them had prayed, passed or
-- gone absent.
--
-- That is not what Dinner with Jesus does. The feature answers ONE
-- question, so a family never has to remember it:
--
--     WHO LEADS THE PRAYER TONIGHT?
--
-- Exactly one person normally leads per dinner. The rotation that
-- matters runs ACROSS dinners, not within one:
--
--     Tue Steve -> Wed Kendyl -> Thu Mandy -> Fri Avery -> Sat Steve
--
-- So there are two distinct things, and the old design conflated them:
--
--   WITHIN TONIGHT   find one eligible leader. Tonight ends as soon as
--                    somebody actually leads.
--   ACROSS DINNERS   remember whose turn comes next. THIS is the
--                    feature, and groups.next_prayer_user_id was
--                    always the field meant to hold it.
--
-- ============================================================
-- THE THREE OUTCOMES FOR TONIGHT'S LEADER
-- ============================================================
-- PRAYED   The leader led. Tonight is immediately complete, and the
--          cross-dinner rotation advances to the next member. Nobody
--          else is offered a turn tonight.
--
-- PASS     The leader is here but would rather not lead. Recorded
--          honestly, without shame. It does NOT advance the
--          cross-dinner rotation -- they keep their place and get
--          another opportunity at the next dinner. Tonight then offers
--          leadership to the next present member as a VOLUNTEER, so a
--          dinner still gets to prayer; if that volunteer leads,
--          tonight is complete but the rotation still belongs to the
--          person who passed.
--
-- ABSENT   The leader is not at dinner. Their turn is SKIPPED: tonight
--          moves straight to the next present member, and if that
--          member leads, the rotation advances from THEM.
--
-- ============================================================
-- THE ADVANCEMENT RULE (the whole feature, in one sentence)
-- ============================================================
-- When somebody leads prayer tonight, the next dinner's leader becomes:
--
--   the FIRST member of tonight's order who PASSED, if anybody passed;
--   otherwise the member immediately AFTER the one who led.
--
-- That single rule produces every case in the spec:
--
--   D leads                     -> next is the member after D
--   D absent, K leads           -> next is the member after K  (D skipped)
--   D passes, K volunteers/leads-> next is D                   (D keeps turn)
--   D absent, K passes, M leads -> next is K                   (D skipped, K keeps turn)
--   nobody leads                -> no write at all; next stays D, because
--                                  tonight's order already begins at D
--
-- Because tonight's order is rotated so that next_prayer_user_id sits
-- at position 1, the "nobody led" and "leader passed" cases need no
-- update to groups at all -- the correct answer is already stored.
--
-- ============================================================
-- WHAT THIS SIMPLIFIES AWAY
-- ============================================================
-- Complexity that existed ONLY to support many leaders in one dinner:
--
--   prayed_members uuid[]        -> prayer_leader_id uuid. A set of
--                                   people who prayed becomes the one
--                                   person who led. Kept as a column
--                                   for historical continuity, but no
--                                   longer read or written by any
--                                   prayer logic.
--   prayer_turns_completed       -> meaningless with one leader. Frozen.
--   next_prayer_id ("up next
--     tonight")                  -> gone. There is no second turn
--                                   tonight. Replaced by next_leader_id,
--                                   which means the NEXT DINNER.
--   pending_count                -> gone.
--   resolve_current_turn(...)    -> resolve_prayer_leader(order, absent,
--     with a prayed_members set     passed). Dropped rather than left
--                                   in place, because a leftover
--                                   second resolver with the old
--                                   semantics is exactly how this
--                                   codebase has regressed before.
--   close_dinner_if_complete()   -> gone. Tonight settles in the single
--                                   statement that records the leader.
--   derive_prayer_state(5 args)  -> 4 args, no prayed set.
--
-- The "at least one person must really have prayed or passed before a
-- night can close" guard is also gone -- and safely so. It existed to
-- stop an attendance change from consuming a rotation turn. Under this
-- model the rotation advances ONLY when somebody actually leads, so
-- marking people absent cannot consume anything. That guarantee is now
-- structural rather than defended by a condition.
--
-- ============================================================
-- WHAT THIS DELIBERATELY KEEPS
-- ============================================================
-- Every reliability property that passed Steve's production UI test:
-- Supabase as the only authority, the PRAYED / PASSED / ABSENT
-- distinction, CAS protection against stale devices, `recorded` so the
-- client can never report a false success, the read-only resync used
-- for realtime recovery and foreground, the frozen roster, and
-- membership reconciliation. None of that changes.
--
-- Rollback: supabase/rollback/20260915000001_one_prayer_leader_per_dinner_rollback.sql

begin;

-- ============================================================
-- SCHEMA: group_verse.prayer_leader_id
-- ============================================================
alter table public.group_verse
  add column if not exists prayer_leader_id uuid;

comment on column public.group_verse.prayer_leader_id is
  'The ONE member who actually led prayer at this dinner, or NULL if '
  'nobody has led yet (2026-09-15). This is the authority for "is '
  'tonight''s prayer complete" -- prayer_complete is exactly '
  'prayer_leader_id is not null. Supersedes prayed_members, which '
  'belonged to the abandoned model where every member prayed once per '
  'dinner.';

comment on column public.group_verse.prayed_members is
  'SUPERSEDED 2026-09-15 by prayer_leader_id. Retained only so the '
  'historical record of dinners before that date stays intact. No '
  'prayer logic reads or writes it. Do not add new readers.';

comment on column public.group_verse.prayer_turns_completed is
  'SUPERSEDED 2026-09-15. Counted turns within a dinner, which is '
  'meaningless now that a dinner has exactly one leader. Frozen at '
  'whatever it was; no prayer logic reads or writes it.';

comment on column public.group_verse.rotation_advanced is
  'Mirror of "prayer_leader_id is not null", written in the same '
  'statement so the two can never diverge (2026-09-15). Retained '
  'because dinners before 2026-09-15 carry real history in it. All '
  'logic reads prayer_leader_id; treat this as display/history only.';

comment on column public.group_verse.passed_members is
  'Members who were present tonight but chose not to lead prayer. '
  'Distinct from absent_members (not at dinner) and from '
  'prayer_leader_id (actually led). Passing never advances the '
  'cross-dinner rotation: the FIRST member here becomes the next '
  'dinner''s leader, so the person who passed keeps their place '
  '(2026-09-15).';

-- ============================================================
-- BACKFILL: carry today's in-flight dinners into the new model
-- ============================================================
-- Dinners that already recorded somebody as having prayed under the old
-- model get that first person as their leader. For a dinner still open
-- TODAY this is the correct reinterpretation: somebody has led, so
-- tonight is complete.
update public.group_verse
set prayer_leader_id = prayed_members[1]
where prayer_leader_id is null
  and coalesce(array_length(prayed_members, 1), 0) > 0;

-- Keep the mirror honest for those same rows.
update public.group_verse
set rotation_advanced = true
where prayer_leader_id is not null
  and rotation_advanced = false;

-- Historical rows from before 2026-08-09 have rotation_advanced = true
-- with an empty prayed_members (prayed_members did not exist yet), so
-- they keep prayer_leader_id = NULL. That is accurate -- their leader
-- genuinely is not recorded anywhere -- and harmless, because only the
-- CURRENT dinner date is ever read by the functions below.

-- ============================================================
-- HELPER: resolve_prayer_leader()
-- ============================================================
-- Tonight's eligible leader: the first member of tonight's order who is
-- neither absent nor has passed. Identity-based, never a position, so a
-- member who returns or un-passes reclaims their exact place in the
-- order and every device that reads the row agrees.
--
-- This answers only "who COULD lead right now". Whether somebody
-- already HAS led is prayer_leader_id's job, never this function's.
create or replace function public.resolve_prayer_leader(
  p_prayer_order uuid[],
  p_absent_members uuid[],
  p_passed_members uuid[]
)
returns uuid
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_len int := coalesce(array_length(p_prayer_order, 1), 0);
  v_i int := 1;
begin
  while v_i <= v_len loop
    if not (p_prayer_order[v_i] = any(coalesce(p_absent_members, '{}'::uuid[])))
       and not (p_prayer_order[v_i] = any(coalesce(p_passed_members, '{}'::uuid[]))) then
      return p_prayer_order[v_i];
    end if;
    v_i := v_i + 1;
  end loop;
  return null;
end;
$$;

comment on function public.resolve_prayer_leader(uuid[], uuid[], uuid[]) is
  'Tonight''s eligible prayer leader: the first member of tonight''s '
  'order who is neither absent nor passed, or NULL if nobody is '
  'eligible. Says nothing about whether prayer already happened -- '
  'that is prayer_leader_id.';

revoke all on function public.resolve_prayer_leader(uuid[], uuid[], uuid[]) from public;
revoke all on function public.resolve_prayer_leader(uuid[], uuid[], uuid[]) from anon;
grant execute on function public.resolve_prayer_leader(uuid[], uuid[], uuid[]) to authenticated;

-- The old resolvers are dropped, not left behind. Both took a
-- prayed_members set and encoded "many leaders per dinner"; leaving
-- either in place would leave a second, wrong answer available to a
-- future caller. That is precisely how prayer rotation regressed in
-- July, and how the client's own prayerRotation.js went stale.
drop function if exists public.resolve_current_turn(uuid[], uuid[], uuid[]);
drop function if exists public.resolve_current_turn(uuid[], uuid[], uuid[], uuid[]);

-- Tonight settles in the one statement that records the leader, so the
-- separate completion gate has nothing left to do.
drop function if exists public.close_dinner_if_complete(uuid, date);

-- ============================================================
-- HELPER: next_leader_after()
-- ============================================================
-- THE ADVANCEMENT RULE, in one place, used by the only function that
-- advances the rotation. Given tonight's order, who passed, and who
-- actually led, returns the next dinner's leader.
create or replace function public.next_leader_after(
  p_prayer_order uuid[],
  p_passed_members uuid[],
  p_leader_id uuid
)
returns uuid
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_order uuid[] := coalesce(p_prayer_order, '{}'::uuid[]);
  v_len int := coalesce(array_length(v_order, 1), 0);
  v_first_passer uuid;
  v_pos int;
begin
  if v_len = 0 or p_leader_id is null then
    return null;
  end if;

  -- A pass never costs somebody their turn. The earliest member of
  -- tonight's order who passed keeps it, even if a later member
  -- volunteered and led instead.
  select u.member_id into v_first_passer
  from unnest(v_order) with ordinality as u(member_id, ordinality)
  where u.member_id = any(coalesce(p_passed_members, '{}'::uuid[]))
  order by u.ordinality
  limit 1;

  if v_first_passer is not null then
    return v_first_passer;
  end if;

  -- Otherwise the rotation moves past whoever actually led. Absent
  -- members earlier in the order are simply skipped, which is what
  -- makes an absence cost that member their turn.
  v_pos := array_position(v_order, p_leader_id);
  if v_pos is null then
    return v_order[1];
  end if;
  return v_order[(v_pos % v_len) + 1];
end;
$$;

comment on function public.next_leader_after(uuid[], uuid[], uuid) is
  'The cross-dinner rotation rule: the first member of tonight''s order '
  'who passed, if anybody passed; otherwise the member immediately '
  'after the one who led (wrapping). This is the single place the '
  'rotation advances, and the reason a family never has to remember '
  'whose turn it is.';

revoke all on function public.next_leader_after(uuid[], uuid[], uuid) from public;
revoke all on function public.next_leader_after(uuid[], uuid[], uuid) from anon;
grant execute on function public.next_leader_after(uuid[], uuid[], uuid) to authenticated;

-- ============================================================
-- HELPER: effective_next_leader()
-- ============================================================
-- groups.next_prayer_user_id is NULL until a group's first dinner
-- completes, but the rotation still has a well-defined answer then:
-- tonight's order already begins with whoever is due, because that is
-- how the order is built. Reporting NULL would leave the UI unable to
-- say "Steve leads again next time" to a family on their very first
-- dinner, or after a night nobody led.
create or replace function public.effective_next_leader(
  p_next_prayer_user_id uuid,
  p_prayer_order uuid[]
)
returns uuid
language sql
immutable
set search_path = ''
as $$
  select coalesce(p_next_prayer_user_id, (coalesce(p_prayer_order, '{}'::uuid[]))[1]);
$$;

comment on function public.effective_next_leader(uuid, uuid[]) is
  'The next dinner''s leader as the client should see it: the '
  'remembered groups.next_prayer_user_id, falling back to the first '
  'member of tonight''s order for a group whose first dinner has not '
  'completed yet. Never invents anybody -- the fallback is exactly the '
  'member the rotation would offer.';

revoke all on function public.effective_next_leader(uuid, uuid[]) from public;
revoke all on function public.effective_next_leader(uuid, uuid[]) from anon;
grant execute on function public.effective_next_leader(uuid, uuid[]) to authenticated;

-- ============================================================
-- HELPER: derive_prayer_state()
-- ============================================================
-- One definition of the derived view of a dinner, so that every RPC
-- below returns values computed by the SAME code instead of
-- hand-copied expressions that drift apart. Re-created with the
-- prayed_members argument removed.
-- Both signatures are dropped: the superseded 5-argument one, and the
-- 4-argument one this file creates, so a repeated or retried deploy of
-- THIS migration is harmless.
drop function if exists public.derive_prayer_state(uuid[], uuid[], uuid[], uuid[], boolean);
drop function if exists public.derive_prayer_state(uuid[], uuid[], uuid[], uuid);

create function public.derive_prayer_state(
  p_prayer_order uuid[],
  p_absent_members uuid[],
  p_passed_members uuid[],
  p_prayer_leader_id uuid
)
returns table(
  current_prayer_id uuid,
  prayer_complete boolean,
  eligible_leader_id uuid
)
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_eligible uuid;
begin
  v_eligible := public.resolve_prayer_leader(
    coalesce(p_prayer_order, '{}'::uuid[]),
    coalesce(p_absent_members, '{}'::uuid[]),
    coalesce(p_passed_members, '{}'::uuid[])
  );

  -- Once somebody has led, tonight offers no further turn. This is the
  -- behavioural heart of the correction: the old model would have
  -- surfaced the next member here.
  if p_prayer_leader_id is not null then
    return query select null::uuid, true, v_eligible;
    return;
  end if;

  return query select v_eligible, false, v_eligible;
end;
$$;

comment on function public.derive_prayer_state(uuid[], uuid[], uuid[], uuid) is
  'Derived view of one dinner: current_prayer_id is tonight''s eligible '
  'leader and becomes NULL the moment anybody leads; prayer_complete is '
  'exactly prayer_leader_id is not null. eligible_leader_id is the raw '
  'resolver output regardless of completion, exposed for reconciliation '
  'logic only.';

revoke all on function public.derive_prayer_state(uuid[], uuid[], uuid[], uuid) from public;
revoke all on function public.derive_prayer_state(uuid[], uuid[], uuid[], uuid) from anon;
grant execute on function public.derive_prayer_state(uuid[], uuid[], uuid[], uuid) to authenticated;

-- ============================================================
-- get_or_create_tonight_session()
-- ============================================================
-- The dinner content half of this function -- auth/membership/archived
-- checks, timezone and canonical date resolution, the cycle-aware
-- 354-dinner no-repeat picker, the roster freeze, and the final content
-- SELECT -- is UNCHANGED from 20260912000001 (verified against live
-- pg_proc before that migration was applied). Only the prayer columns
-- it returns change.
drop function if exists public.get_or_create_tonight_session(uuid);

create function public.get_or_create_tonight_session(group_id_input uuid)
returns table(
  session_id uuid,
  verse_date date,
  dinner_verse_id uuid,
  verse_ref text,
  category text,
  verse_text text,
  context_text text,
  question_level_1 text,
  question_level_2 text,
  question_level_3 text,
  prayer_text text,
  prayer_order uuid[],
  absent_members uuid[],
  passed_members uuid[],
  prayer_leader_id uuid,
  current_prayer_id uuid,
  next_leader_id uuid,
  prayer_complete boolean,
  was_created boolean
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_today date := public.assert_prayer_member(group_id_input);
  v_tz text;
  v_picked_verse_id uuid;
  v_next_starter uuid;
  v_prayer_order uuid[];
  v_existing_id uuid;
  v_starter_pos int;
  v_was_created boolean;
  v_current_order uuid[];
  v_current_members uuid[];
  v_missing uuid[];
  v_heal_absent uuid[];
  v_heal_passed uuid[];
  v_heal_leader uuid;
  v_has_activity boolean;
  v_final_order uuid[];
  v_final_absent uuid[];
  v_final_passed uuid[];
  v_final_leader uuid;
  v_state record;
  v_next_leader uuid;
  v_cycle_started_at timestamptz;
begin
  select coalesce(g.timezone, 'America/Chicago') into v_tz
  from public.groups g where g.id = group_id_input;

  select gv.id into v_existing_id
  from public.group_verse gv
  where gv.group_id = group_id_input and gv.verse_date = v_today;

  v_was_created := v_existing_id is null;

  if v_existing_id is null then
    select array_agg(p.id order by p.created_at, p.id)
    into v_prayer_order
    from public.profiles p
    where p.group_id = group_id_input;

    v_prayer_order := coalesce(v_prayer_order, '{}');

    -- Tonight's order is rotated so that the remembered next leader
    -- sits at position 1. This is what makes the cross-dinner rotation
    -- actually show up at the table, and it is why "nobody led" needs
    -- no write to groups: the right answer is already stored there.
    select g.next_prayer_user_id into v_next_starter
    from public.groups g
    where g.id = group_id_input;

    if v_next_starter is not null and v_next_starter = any(v_prayer_order) then
      v_starter_pos := array_position(v_prayer_order, v_next_starter);
      v_prayer_order := v_prayer_order[v_starter_pos:array_length(v_prayer_order, 1)]
                         || v_prayer_order[1:v_starter_pos - 1];
    end if;

    -- ---- Group-level, cycle-aware no-repeat picker (2026-09-09) ----
    -- Reproduced unchanged. The 354-dinner library and its no-repeat
    -- behaviour are not touched by this migration.
    select g.rotation_cycle_started_at into v_cycle_started_at
    from public.groups g where g.id = group_id_input;

    select dv.id into v_picked_verse_id
    from public.dinner_verses dv
    where dv.active = true
      and dv.id not in (
        select gv2.dinner_verse_id
        from public.group_verse gv2
        where gv2.group_id = group_id_input
          and gv2.dinner_verse_id is not null
          and gv2.created_at >= v_cycle_started_at
      )
    order by random()
    limit 1;

    if v_picked_verse_id is null then
      update public.groups
      set rotation_cycle_started_at = now()
      where id = group_id_input
      returning rotation_cycle_started_at into v_cycle_started_at;

      select dv.id into v_picked_verse_id
      from public.dinner_verses dv
      where dv.active = true
        and dv.id not in (
          select gv2.dinner_verse_id
          from public.group_verse gv2
          where gv2.group_id = group_id_input
            and gv2.dinner_verse_id is not null
            and gv2.created_at >= v_cycle_started_at
        )
      order by random()
      limit 1;
    end if;
    -- ---- END picker ----

    if v_picked_verse_id is null then
      raise exception 'No active verses available';
    end if;

    -- absent_members and passed_members default to '{}' and
    -- prayer_leader_id to NULL, so every dinner starts with everyone
    -- present, nobody having declined, and nobody having led.
    insert into public.group_verse
      (group_id, verse_date, dinner_verse_id, prayer_order, prayer_tier, timezone_used, rotation_advanced)
    values
      (group_id_input, v_today, v_picked_verse_id, v_prayer_order, 'level_1', v_tz, false)
    on conflict on constraint group_verse_group_id_verse_date_key do nothing
    returning id into v_existing_id;
    v_was_created := v_existing_id is not null;
  else
    -- ROSTER FREEZE. While the dinner has had no activity at all the
    -- roster still tracks membership, so a family finishing signup at
    -- the table is not excluded from their own first dinner. The first
    -- pass, absence or prayer freezes it, so a member who joins the
    -- group mid-dinner joins the NEXT dinner's rotation instead.
    select gv.prayer_order, gv.absent_members, gv.passed_members, gv.prayer_leader_id
    into v_current_order, v_heal_absent, v_heal_passed, v_heal_leader
    from public.group_verse gv
    where gv.id = v_existing_id;

    select coalesce(array_agg(p.id order by p.created_at, p.id), '{}')
    into v_current_members
    from public.profiles p
    where p.group_id = group_id_input;

    v_has_activity :=
      v_heal_leader is not null
      or coalesce(array_length(v_heal_passed, 1), 0) > 0
      or coalesce(array_length(v_heal_absent, 1), 0) > 0;

    if not v_has_activity then
      if coalesce(array_length(v_current_order, 1), 0) = 0 then
        update public.group_verse
        set prayer_order = v_current_members
        where id = v_existing_id;
      else
        select coalesce(array_agg(m), '{}') into v_missing
        from unnest(v_current_members) as m
        where m <> all(v_current_order);

        if coalesce(array_length(v_missing, 1), 0) > 0 then
          update public.group_verse
          set prayer_order = v_current_order || v_missing
          where id = v_existing_id;
        end if;
      end if;
    end if;
  end if;

  select gv.prayer_order, gv.absent_members, gv.passed_members, gv.prayer_leader_id
  into v_final_order, v_final_absent, v_final_passed, v_final_leader
  from public.group_verse gv
  where gv.group_id = group_id_input and gv.verse_date = v_today;

  select * into v_state
  from public.derive_prayer_state(v_final_order, v_final_absent, v_final_passed, v_final_leader);

  select g.next_prayer_user_id into v_next_leader
  from public.groups g where g.id = group_id_input;

  return query
  select
    gv.id, gv.verse_date, gv.dinner_verse_id,
    dv.verse_ref, dv.category, dv.verse_text, dv.context_text,
    dv.question_level_1, dv.question_level_2, dv.question_level_3,
    case gv.prayer_tier
      when 'level_3' then coalesce(dv.prayer_level_3, dv.prayer_level_1)
      when 'level_2' then coalesce(dv.prayer_level_2, dv.prayer_level_1)
      else dv.prayer_level_1
    end,
    gv.prayer_order,
    gv.absent_members,
    gv.passed_members,
    gv.prayer_leader_id,
    v_state.current_prayer_id,
    public.effective_next_leader(v_next_leader, v_final_order),
    v_state.prayer_complete,
    v_was_created
  from public.group_verse gv
  join public.dinner_verses dv on dv.id = gv.dinner_verse_id
  where gv.group_id = group_id_input and gv.verse_date = v_today;
end;
$$;

comment on function public.get_or_create_tonight_session(uuid) is
  'Gets or creates the single canonical group_verse row for this group '
  'and today, with tonight''s order rotated so the remembered next '
  'leader (groups.next_prayer_user_id) is first. Dinner selection is '
  'the unchanged cycle-aware no-repeat picker over the 354-dinner '
  'library. Returns dinner content plus tonight''s ONE-leader prayer '
  'state (2026-09-15): current_prayer_id is the eligible leader and '
  'goes NULL once anybody leads; next_leader_id is the NEXT DINNER''s '
  'leader, not a second turn tonight.';

revoke all on function public.get_or_create_tonight_session(uuid) from public;
revoke all on function public.get_or_create_tonight_session(uuid) from anon;
grant execute on function public.get_or_create_tonight_session(uuid) to authenticated;

-- ============================================================
-- get_prayer_session_state() -- read-only authoritative resync
-- ============================================================
-- The cheap, side-effect-free "what is true right now". The client
-- calls it to confirm a mutation actually landed, and to recover after
-- a realtime channel error/timeout/close or a return from the
-- background. Creates nothing.
drop function if exists public.get_prayer_session_state(uuid);

create function public.get_prayer_session_state(group_id_input uuid)
returns table(
  session_id uuid,
  verse_date date,
  prayer_order uuid[],
  absent_members uuid[],
  passed_members uuid[],
  prayer_leader_id uuid,
  current_prayer_id uuid,
  next_leader_id uuid,
  prayer_complete boolean,
  session_exists boolean
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_today date := public.assert_prayer_member(group_id_input);
  v_row public.group_verse;
  v_state record;
  v_next_leader uuid;
begin
  select gv.* into v_row
  from public.group_verse gv
  where gv.group_id = group_id_input and gv.verse_date = v_today;

  select g.next_prayer_user_id into v_next_leader
  from public.groups g where g.id = group_id_input;

  if v_row.id is null then
    -- No dinner tonight yet. Report that honestly rather than
    -- fabricating one -- only get_or_create_tonight_session() may
    -- create a session.
    return query select
      null::uuid, v_today, '{}'::uuid[], '{}'::uuid[], '{}'::uuid[],
      null::uuid, null::uuid, v_next_leader, false, false;
    return;
  end if;

  select * into v_state
  from public.derive_prayer_state(
    v_row.prayer_order, v_row.absent_members, v_row.passed_members, v_row.prayer_leader_id
  );

  return query select
    v_row.id, v_row.verse_date, v_row.prayer_order,
    v_row.absent_members, v_row.passed_members, v_row.prayer_leader_id,
    v_state.current_prayer_id,
    public.effective_next_leader(v_next_leader, v_row.prayer_order),
    v_state.prayer_complete, true;
end;
$$;

comment on function public.get_prayer_session_state(uuid) is
  'Read-only authoritative prayer state for tonight''s dinner. Creates '
  'nothing and returns session_exists = false when no dinner row exists '
  'yet. Used by the client to CONFIRM a mutation landed and to resync '
  'after realtime failure or a return from the background.';

revoke all on function public.get_prayer_session_state(uuid) from public;
revoke all on function public.get_prayer_session_state(uuid) from anon;
grant execute on function public.get_prayer_session_state(uuid) to authenticated;

-- ============================================================
-- record_prayer_leader() -- the one mutation that completes a dinner
-- ============================================================
-- Replaces complete_prayer_turn(), which is dropped rather than
-- redefined: its name and its semantics both belonged to the
-- many-turns-per-dinner model, and leaving a function called
-- "complete_prayer_turn" around invites exactly the wrong mental model.
--
-- ANY member of the table may call this for whoever is leading. The
-- leader does not need their own phone, does not need the app open, and
-- does not need to be the person tapping. One phone passed around the
-- table runs a whole dinner.
drop function if exists public.complete_prayer_turn(uuid, uuid);
drop function if exists public.complete_prayer_turn(uuid, int);
drop function if exists public.record_prayer_leader(uuid, uuid);

create function public.record_prayer_leader(
  group_id_input uuid,
  expected_leader_id uuid
)
returns table(
  prayer_order uuid[],
  absent_members uuid[],
  passed_members uuid[],
  prayer_leader_id uuid,
  current_prayer_id uuid,
  next_leader_id uuid,
  prayer_complete boolean,
  recorded boolean
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_today date := public.assert_prayer_member(group_id_input);
  v_order uuid[];
  v_absent uuid[];
  v_passed uuid[];
  v_leader uuid;
  v_eligible uuid;
  v_recorded boolean := false;
  v_new_next uuid;
  v_state record;
  v_next_leader uuid;
begin
  -- FOR UPDATE makes resolve-then-record a serialized critical
  -- section, so two devices tapping at the same instant queue rather
  -- than both acting on the same pre-write snapshot.
  select gv.prayer_order, gv.absent_members, gv.passed_members, gv.prayer_leader_id
  into v_order, v_absent, v_passed, v_leader
  from public.group_verse gv
  where gv.group_id = group_id_input and gv.verse_date = v_today
  for update;

  if v_order is null then
    raise exception 'No dinner session started yet';
  end if;
  if coalesce(array_length(v_order, 1), 0) = 0 then
    raise exception 'No members to rotate';
  end if;

  -- Only if nobody has led yet, and only for the member the caller
  -- believes is leading. A stale device names somebody who is no
  -- longer eligible and is refused, mutating nothing.
  if v_leader is null then
    v_eligible := public.resolve_prayer_leader(v_order, v_absent, v_passed);

    if v_eligible is not null
       and expected_leader_id is not null
       and v_eligible = expected_leader_id then
      v_new_next := public.next_leader_after(v_order, v_passed, v_eligible);

      -- One statement records the leader and settles the dinner. The
      -- "prayer_leader_id is null" guard is the idempotency guarantee:
      -- a second tap finds zero rows and cannot overwrite the leader or
      -- advance the rotation twice.
      update public.group_verse gv
      set prayer_leader_id = v_eligible,
          rotation_advanced = true
      where gv.group_id = group_id_input
        and gv.verse_date = v_today
        and gv.prayer_leader_id is null
      returning gv.prayer_leader_id into v_leader;

      v_recorded := v_leader is not null;

      if v_recorded then
        -- The cross-dinner rotation advances here and nowhere else.
        -- group_verse is locked/updated before groups, matching
        -- reconcile_current_prayer_session()'s lock order so a
        -- simultaneous membership change cannot deadlock against this.
        update public.groups
        set next_prayer_user_id = v_new_next
        where id = group_id_input;
      end if;
    end if;
  end if;

  select gv.prayer_order, gv.absent_members, gv.passed_members, gv.prayer_leader_id
  into v_order, v_absent, v_passed, v_leader
  from public.group_verse gv
  where gv.group_id = group_id_input and gv.verse_date = v_today;

  select * into v_state
  from public.derive_prayer_state(v_order, v_absent, v_passed, v_leader);

  select g.next_prayer_user_id into v_next_leader
  from public.groups g where g.id = group_id_input;

  return query select
    v_order, v_absent, v_passed, v_leader,
    v_state.current_prayer_id,
    public.effective_next_leader(v_next_leader, v_order),
    v_state.prayer_complete,
    v_recorded;
end;
$$;

comment on function public.record_prayer_leader(uuid, uuid) is
  'Records that expected_leader_id ACTUALLY led prayer at tonight''s '
  'dinner, if and only if nobody has led yet and the server still '
  'agrees they are the eligible leader. This is the only function that '
  'advances groups.next_prayer_user_id, and it does so exactly once '
  'per dinner. Returns `recorded` so a caller can never mistake a '
  'refused or stale CAS for a success. Any member of the table may '
  'call it for whoever is leading.';

revoke all on function public.record_prayer_leader(uuid, uuid) from public;
revoke all on function public.record_prayer_leader(uuid, uuid) from anon;
grant execute on function public.record_prayer_leader(uuid, uuid) to authenticated;

-- ============================================================
-- pass_prayer_turn() -- decline tonight, keep your turn
-- ============================================================
-- Writes passed_members ONLY. Never prayer_leader_id (which would lie
-- about prayer), never absent_members (which would lie about
-- attendance), and never groups.next_prayer_user_id -- that last one is
-- the core rule: PASSING DOES NOT ADVANCE THE CROSS-DINNER ROTATION.
drop function if exists public.pass_prayer_turn(uuid, uuid);

create function public.pass_prayer_turn(
  group_id_input uuid,
  expected_leader_id uuid
)
returns table(
  prayer_order uuid[],
  absent_members uuid[],
  passed_members uuid[],
  prayer_leader_id uuid,
  current_prayer_id uuid,
  next_leader_id uuid,
  prayer_complete boolean,
  recorded boolean
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_today date := public.assert_prayer_member(group_id_input);
  v_order uuid[];
  v_absent uuid[];
  v_passed uuid[];
  v_leader uuid;
  v_eligible uuid;
  v_new_passed uuid[];
  v_recorded boolean := false;
  v_state record;
  v_next_leader uuid;
begin
  select gv.prayer_order, gv.absent_members, gv.passed_members, gv.prayer_leader_id
  into v_order, v_absent, v_passed, v_leader
  from public.group_verse gv
  where gv.group_id = group_id_input and gv.verse_date = v_today
  for update;

  if v_order is null then
    raise exception 'No dinner session started yet';
  end if;
  if coalesce(array_length(v_order, 1), 0) = 0 then
    raise exception 'No members to rotate';
  end if;

  if v_leader is null then
    v_eligible := public.resolve_prayer_leader(v_order, v_absent, v_passed);

    if v_eligible is not null
       and expected_leader_id is not null
       and v_eligible = expected_leader_id then
      update public.group_verse gv
      set passed_members = gv.passed_members || v_eligible
      where gv.group_id = group_id_input
        and gv.verse_date = v_today
        and not (v_eligible = any(gv.passed_members))
        and gv.prayer_leader_id is null
      returning gv.passed_members into v_new_passed;

      v_recorded := v_new_passed is not null;
    end if;
  end if;

  select gv.prayer_order, gv.absent_members, gv.passed_members, gv.prayer_leader_id
  into v_order, v_absent, v_passed, v_leader
  from public.group_verse gv
  where gv.group_id = group_id_input and gv.verse_date = v_today;

  select * into v_state
  from public.derive_prayer_state(v_order, v_absent, v_passed, v_leader);

  select g.next_prayer_user_id into v_next_leader
  from public.groups g where g.id = group_id_input;

  return query select
    v_order, v_absent, v_passed, v_leader,
    v_state.current_prayer_id,
    public.effective_next_leader(v_next_leader, v_order),
    v_state.prayer_complete,
    v_recorded;
end;
$$;

comment on function public.pass_prayer_turn(uuid, uuid) is
  'Records that tonight''s eligible leader is present but would rather '
  'not lead. Writes passed_members ONLY and never advances '
  'groups.next_prayer_user_id, so the person who passed keeps their '
  'place and leads at the next dinner. Tonight then offers leadership '
  'to the next present member as a volunteer, so the dinner can still '
  'get to prayer. CAS-guarded and idempotent.';

revoke all on function public.pass_prayer_turn(uuid, uuid) from public;
revoke all on function public.pass_prayer_turn(uuid, uuid) from anon;
grant execute on function public.pass_prayer_turn(uuid, uuid) to authenticated;

-- ============================================================
-- set_member_passed() -- explicit toggle, including un-pass
-- ============================================================
-- pass_prayer_turn() is the CAS-guarded button for the eligible leader.
-- This is the un-guarded toggle used to put somebody who passed back
-- into tonight's reckoning ("actually, I will pray"). Writes
-- passed_members ONLY.
drop function if exists public.set_member_passed(uuid, uuid, boolean);

create function public.set_member_passed(
  group_id_input uuid,
  member_id_input uuid,
  passed boolean
)
returns table(
  prayer_order uuid[],
  absent_members uuid[],
  passed_members uuid[],
  prayer_leader_id uuid,
  current_prayer_id uuid,
  next_leader_id uuid,
  prayer_complete boolean,
  recorded boolean
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_today date := public.assert_prayer_member(group_id_input);
  v_order uuid[];
  v_absent uuid[];
  v_passed uuid[];
  v_leader uuid;
  v_recorded boolean;
  v_state record;
  v_next_leader uuid;
begin
  if not exists (
    select 1 from public.profiles
    where id = member_id_input and group_id = group_id_input
  ) then
    raise exception 'That person is not a member of this table';
  end if;

  -- Atomic, race-safe toggle: the CASE is evaluated against
  -- gv.passed_members as it exists when this UPDATE takes the row
  -- lock, never against a value read earlier. The member who actually
  -- led can never also be marked as having passed.
  update public.group_verse gv
  set passed_members = case
    when passed then
      case when member_id_input = any(gv.passed_members)
             or member_id_input is not distinct from gv.prayer_leader_id
           then gv.passed_members
           else gv.passed_members || member_id_input end
    else
      array_remove(gv.passed_members, member_id_input)
    end
  where gv.group_id = group_id_input and gv.verse_date = v_today
  returning gv.prayer_order, gv.absent_members, gv.passed_members, gv.prayer_leader_id
  into v_order, v_absent, v_passed, v_leader;

  if v_order is null then
    raise exception 'No dinner session started yet';
  end if;

  v_recorded := (member_id_input = any(v_passed)) = passed;

  -- Never touches prayer_leader_id or groups.next_prayer_user_id.
  select * into v_state
  from public.derive_prayer_state(v_order, v_absent, v_passed, v_leader);

  select g.next_prayer_user_id into v_next_leader
  from public.groups g where g.id = group_id_input;

  return query select
    v_order, v_absent, v_passed, v_leader,
    v_state.current_prayer_id,
    public.effective_next_leader(v_next_leader, v_order),
    v_state.prayer_complete,
    v_recorded;
end;
$$;

comment on function public.set_member_passed(uuid, uuid, boolean) is
  'Explicit passed_members toggle for a specific member. passed = false '
  'is how somebody who declined is put back into tonight''s reckoning; '
  'they reclaim their exact place in the order, because eligibility is '
  'resolved by identity and prayer_order is never rewritten. Cannot '
  'mark the member who actually led as having passed. Writes '
  'passed_members ONLY.';

revoke all on function public.set_member_passed(uuid, uuid, boolean) from public;
revoke all on function public.set_member_passed(uuid, uuid, boolean) from anon;
grant execute on function public.set_member_passed(uuid, uuid, boolean) to authenticated;

-- ============================================================
-- set_member_absent() -- not at dinner tonight
-- ============================================================
-- Writes absent_members ONLY. An absence skips that member for
-- tonight, handing leadership to the next present member; if that
-- member leads, the rotation advances from THEM, which is what makes
-- an absence cost the absent member their turn. It never writes
-- prayer_leader_id or groups.next_prayer_user_id, so attendance alone
-- can neither complete a dinner nor move the rotation.
drop function if exists public.set_member_absent(uuid, uuid, boolean);

create function public.set_member_absent(
  group_id_input uuid,
  member_id_input uuid,
  absent boolean
)
returns table(
  prayer_order uuid[],
  absent_members uuid[],
  passed_members uuid[],
  prayer_leader_id uuid,
  current_prayer_id uuid,
  next_leader_id uuid,
  prayer_complete boolean,
  recorded boolean
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_today date := public.assert_prayer_member(group_id_input);
  v_order uuid[];
  v_absent uuid[];
  v_passed uuid[];
  v_leader uuid;
  v_recorded boolean;
  v_state record;
  v_next_leader uuid;
begin
  if not exists (
    select 1 from public.profiles
    where id = member_id_input and group_id = group_id_input
  ) then
    raise exception 'That person is not a member of this table';
  end if;

  update public.group_verse gv
  set absent_members = case
    when absent then
      case when member_id_input = any(gv.absent_members) then gv.absent_members
           else gv.absent_members || member_id_input end
    else
      array_remove(gv.absent_members, member_id_input)
    end
  where gv.group_id = group_id_input and gv.verse_date = v_today
  returning gv.prayer_order, gv.absent_members, gv.passed_members, gv.prayer_leader_id
  into v_order, v_absent, v_passed, v_leader;

  if v_order is null then
    raise exception 'No dinner session started yet';
  end if;

  v_recorded := (member_id_input = any(v_absent)) = absent;

  select * into v_state
  from public.derive_prayer_state(v_order, v_absent, v_passed, v_leader);

  select g.next_prayer_user_id into v_next_leader
  from public.groups g where g.id = group_id_input;

  return query select
    v_order, v_absent, v_passed, v_leader,
    v_state.current_prayer_id,
    public.effective_next_leader(v_next_leader, v_order),
    v_state.prayer_complete,
    v_recorded;
end;
$$;

comment on function public.set_member_absent(uuid, uuid, boolean) is
  'Marks a member Present or Not Here for TONIGHT only. Writes '
  'group_verse.absent_members ONLY -- never prayer_order, '
  'passed_members, prayer_leader_id or groups.next_prayer_user_id. The '
  'toggle is a single atomic UPDATE against the row''s own current '
  'value, immune to the lost-update race between two devices. A member '
  'marked present again reclaims their exact place in the order.';

revoke all on function public.set_member_absent(uuid, uuid, boolean) from public;
revoke all on function public.set_member_absent(uuid, uuid, boolean) from anon;
grant execute on function public.set_member_absent(uuid, uuid, boolean) to authenticated;

-- ============================================================
-- reconcile_current_prayer_session() -- membership changes
-- ============================================================
-- Keeps tonight's roster and identity sets aligned with real
-- membership. A departed member left in the order strands the rotation
-- on somebody the client cannot even name ("Someone"), so departures
-- are applied immediately even mid-dinner. New members are appended
-- only while the dinner has had no activity; after that they join the
-- next dinner's rotation.
create or replace function public.reconcile_current_prayer_session(group_id_input uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tz text;
  v_today date;
  v_session_id uuid;
  v_order uuid[];
  v_absent uuid[];
  v_passed uuid[];
  v_leader uuid;
  v_members uuid[];
  v_retained uuid[];
  v_missing uuid[];
  v_new_order uuid[];
  v_new_absent uuid[];
  v_new_passed uuid[];
  v_has_activity boolean;
begin
  select coalesce(g.timezone, 'America/Chicago')
  into v_tz
  from public.groups g
  where g.id = group_id_input and g.archived_at is null;

  if v_tz is null then
    return;
  end if;

  select coalesce(array_agg(p.id order by p.created_at, p.id), '{}'::uuid[])
  into v_members
  from public.profiles p
  where p.group_id = group_id_input;

  v_today := public.canonical_dinner_date(v_tz);

  select gv.id, gv.prayer_order, gv.absent_members, gv.passed_members, gv.prayer_leader_id
  into v_session_id, v_order, v_absent, v_passed, v_leader
  from public.group_verse gv
  where gv.group_id = group_id_input and gv.verse_date = v_today
  for update;

  -- No dinner yet, or tonight already has a leader: there is no live
  -- reckoning to reconcile. A completed dinner is never rewritten.
  if v_session_id is null or v_leader is not null then
    -- A remembered next leader who is no longer a member must not be
    -- carried into the next dinner.
    update public.groups g
    set next_prayer_user_id = case
      when coalesce(array_length(v_members, 1), 0) = 0 then null
      else v_members[1]
    end
    where g.id = group_id_input
      and g.next_prayer_user_id is not null
      and not (g.next_prayer_user_id = any(v_members));

    return;
  end if;

  v_order := coalesce(v_order, '{}'::uuid[]);
  v_absent := coalesce(v_absent, '{}'::uuid[]);
  v_passed := coalesce(v_passed, '{}'::uuid[]);

  v_has_activity :=
    coalesce(array_length(v_passed, 1), 0) > 0
    or coalesce(array_length(v_absent, 1), 0) > 0;

  select coalesce(array_agg(u.member_id order by u.ordinality), '{}'::uuid[])
  into v_retained
  from unnest(v_order) with ordinality as u(member_id, ordinality)
  where u.member_id = any(v_members);

  if v_has_activity then
    v_missing := '{}'::uuid[];
  else
    select coalesce(array_agg(u.member_id order by u.ordinality), '{}'::uuid[])
    into v_missing
    from unnest(v_members) with ordinality as u(member_id, ordinality)
    where not (u.member_id = any(v_retained));
  end if;

  v_new_order := v_retained || v_missing;

  select coalesce(array_agg(u.member_id order by u.ordinality), '{}'::uuid[])
  into v_new_absent
  from unnest(v_absent) with ordinality as u(member_id, ordinality)
  where u.member_id = any(v_members);

  select coalesce(array_agg(u.member_id order by u.ordinality), '{}'::uuid[])
  into v_new_passed
  from unnest(v_passed) with ordinality as u(member_id, ordinality)
  where u.member_id = any(v_members);

  update public.group_verse gv
  set prayer_order = v_new_order,
      absent_members = v_new_absent,
      passed_members = v_new_passed
  where gv.id = v_session_id;

  -- Lock order matches record_prayer_leader(): group_verse first, then
  -- groups, so a simultaneous removal and prayer cannot deadlock.
  --
  -- Note what is NOT here: nothing settles the dinner. Under the
  -- one-leader model the rotation advances only when somebody actually
  -- leads, so a membership change can never consume a family's turn --
  -- that guarantee is structural now, not a condition to remember.
  update public.groups g
  set next_prayer_user_id = case
    when coalesce(array_length(v_members, 1), 0) = 0 then null
    else v_new_order[1]
  end
  where g.id = group_id_input
    and g.next_prayer_user_id is not null
    and not (g.next_prayer_user_id = any(v_members));
end;
$$;

comment on function public.reconcile_current_prayer_session(uuid) is
  'Internal trigger helper that keeps tonight''s prayer_order, '
  'absent_members and passed_members aligned with real group '
  'membership. Removes departed members immediately, appends new ones '
  'only while the dinner has had no activity, and never rewrites a '
  'dinner that already has a leader. Cannot advance the cross-dinner '
  'rotation. Not executable by app roles.';

revoke all on function public.reconcile_current_prayer_session(uuid) from public;
revoke all on function public.reconcile_current_prayer_session(uuid) from anon;
revoke all on function public.reconcile_current_prayer_session(uuid) from authenticated;

-- ============================================================
-- Repair pass: align live dinners with the new model
-- ============================================================
-- Idempotent, and touches neither completed dinners nor any dinner
-- content.
do $$
declare
  v_group_id uuid;
begin
  for v_group_id in
    select g.id from public.groups g where g.archived_at is null
  loop
    perform public.reconcile_current_prayer_session(v_group_id);
  end loop;
end;
$$;

commit;

-- ============================================================
-- VERIFICATION (run after applying)
-- ============================================================
-- 1. prayer_leader_id exists and is nullable:
--      select column_name, data_type, is_nullable
--      from information_schema.columns
--      where table_name = 'group_verse' and column_name = 'prayer_leader_id';
-- 2. The one-leader function set is live and the old resolvers are gone:
--      select p.proname, pg_get_function_identity_arguments(p.oid)
--      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
--      where n.nspname = 'public'
--        and p.proname in ('resolve_prayer_leader','next_leader_after',
--          'derive_prayer_state','get_prayer_session_state',
--          'get_or_create_tonight_session','record_prayer_leader',
--          'pass_prayer_turn','set_member_passed','set_member_absent',
--          'resolve_current_turn','complete_prayer_turn',
--          'close_dinner_if_complete')
--      order by p.proname;
--    resolve_current_turn, complete_prayer_turn and
--    close_dinner_if_complete must NOT appear.
-- 3. The rotation_advanced mirror agrees with prayer_leader_id for
--    every dinner from 2026-08-09 onward:
--      select count(*) from public.group_verse
--      where verse_date >= '2026-08-09'
--        and rotation_advanced <> (prayer_leader_id is not null);
--    Must be 0. Earlier rows are excluded because they pre-date
--    prayed_members, so their leader is genuinely unrecorded while
--    rotation_advanced is true -- see the backfill note above.
-- 4. No dinner being played TONIGHT has an unnameable member in its
--    order:
--      select gv.id, gv.group_id
--      from public.group_verse gv
--      join public.groups g on g.id = gv.group_id
--      where gv.prayer_leader_id is null
--        and gv.verse_date = public.canonical_dinner_date(
--              coalesce(g.timezone, 'America/Chicago'))
--        and exists (
--          select 1 from unnest(gv.prayer_order) as m
--          where m not in (select id from public.profiles where group_id = gv.group_id)
--        );
--    Must be empty.
-- 5. Every live group's remembered next leader is actually a member:
--      select g.id from public.groups g
--      where g.archived_at is null
--        and g.next_prayer_user_id is not null
--        and g.next_prayer_user_id not in (
--          select p.id from public.profiles p where p.group_id = g.id);
--    Must be empty.
