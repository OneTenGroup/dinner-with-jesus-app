-- ROLLBACK for 20260915000001_one_prayer_leader_per_dinner.sql
-- Date: 2026-09-15
--
-- This directory is NOT part of the migration sequence. The Supabase
-- CLI only applies supabase/migrations/*.sql, so nothing here runs
-- automatically. Apply it by hand, deliberately.
--
-- ============================================================
-- THIS IS STEP 1 OF 2
-- ============================================================
-- Rolling back means restoring the many-turns-per-dinner model from
-- 20260912000001. Rather than duplicate ~700 lines of that migration's
-- SQL here -- where the copy would silently drift from the original --
-- this file only does what that migration cannot do for itself, and
-- then you re-apply the real thing:
--
--   STEP 1  run this file
--   STEP 2  re-apply, verbatim:
--           supabase/migrations/20260912000001_prayer_state_machine_hardening.sql
--
-- Step 1 is required because several functions' RETURNS TABLE shapes
-- changed on 2026-09-15. `create or replace function` cannot change a
-- return type, so 20260912000001 would fail partway through on
-- get_prayer_session_state() unless the new shapes are dropped first.
-- 20260912000001 already drops and re-creates
-- get_or_create_tonight_session(), complete_prayer_turn(),
-- set_member_absent(), set_member_passed() and pass_prayer_turn()
-- itself, so those need no help here.
--
-- ============================================================
-- READ THIS BEFORE RUNNING
-- ============================================================
-- 1. DEPLOY THE OLD CLIENT FIRST. The 2026-09-15 client calls
--    record_prayer_leader() and reads prayer_leader_id /
--    next_leader_id / prayer_complete. Dropping those while it is live
--    breaks prayer for every user. Roll the frontend back to the
--    commit before this feature, confirm it is serving, and only then
--    run this.
--
-- 2. ROLL BACK BETWEEN DINNERS, NOT DURING ONE. The two models
--    disagree about what a dinner IS. Under the one-leader model a
--    dinner with a leader is finished; under the restored model it is
--    finished only when every member has prayed, passed or gone
--    absent. A dinner that is complete tonight will therefore reopen
--    and start asking the rest of the family to pray. The backfill
--    below makes that as sane as possible, but it cannot make it
--    invisible.
--
-- 3. prayer_leader_id IS DELIBERATELY NOT DROPPED. Dropping it
--    destroys the real record of who led each dinner since
--    2026-09-15 and cannot be undone. It becomes inert once the
--    functions below are gone. If it must eventually go, do it as a
--    separate reviewed migration once nothing reads it:
--      alter table public.group_verse drop column prayer_leader_id;

begin;

-- ------------------------------------------------------------
-- 1. Give the restored model something to read
-- ------------------------------------------------------------
-- The restored functions resolve turns from prayed_members, which
-- 2026-09-15 stopped writing. Seed it from the recorded leader so a
-- dinner that had a leader at least shows that person as having
-- prayed, instead of appearing as though nobody ever did.
update public.group_verse
set prayed_members = array[prayer_leader_id],
    prayer_turns_completed = 1
where prayer_leader_id is not null
  and coalesce(array_length(prayed_members, 1), 0) = 0;

-- rotation_advanced is already the mirror of "a leader was recorded",
-- which is exactly what the restored model means by "this night is
-- closed", so it needs no adjustment.

-- ------------------------------------------------------------
-- 2. Drop the 2026-09-15 function set
-- ------------------------------------------------------------
-- record_prayer_leader() has no counterpart in the restored model --
-- complete_prayer_turn() takes its place.
drop function if exists public.record_prayer_leader(uuid, uuid);

-- Dropped so 20260912000001's `create or replace` can put the
-- five-argument version back.
drop function if exists public.derive_prayer_state(uuid[], uuid[], uuid[], uuid);

-- Dropped so 20260912000001 can re-create it with its own, different
-- RETURNS TABLE shape. This is the one that would otherwise fail.
drop function if exists public.get_prayer_session_state(uuid);

-- Helpers that exist only for the one-leader rotation.
drop function if exists public.next_leader_after(uuid[], uuid[], uuid);
drop function if exists public.effective_next_leader(uuid, uuid[]);
drop function if exists public.resolve_prayer_leader(uuid[], uuid[], uuid[]);

-- reconcile_current_prayer_session() is left alone: 20260912000001
-- replaces it with `create or replace` and the signature is unchanged.
-- Between this file and step 2 it will briefly reference
-- prayer_leader_id, which still exists, so it stays valid throughout.

commit;

-- ============================================================
-- NOW RUN STEP 2
-- ============================================================
--   supabase db query --linked -f \
--     supabase/migrations/20260912000001_prayer_state_machine_hardening.sql
--
-- That re-creates resolve_current_turn (both arities),
-- derive_prayer_state (five arguments), close_dinner_if_complete,
-- assert_prayer_member, get_prayer_session_state,
-- get_or_create_tonight_session, complete_prayer_turn,
-- pass_prayer_turn, set_member_passed, set_member_absent and
-- reconcile_current_prayer_session, and runs its own repair pass.
--
-- ============================================================
-- POST-ROLLBACK VERIFICATION
-- ============================================================
-- 1. The one-leader functions are gone:
--      select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
--      where n.nspname = 'public'
--        and p.proname in ('record_prayer_leader','resolve_prayer_leader',
--          'next_leader_after','effective_next_leader');
--    Must be empty.
-- 2. The restored set is back, with resolve_current_turn present at
--    BOTH arities and complete_prayer_turn returning `recorded`:
--      select p.proname, pg_get_function_identity_arguments(p.oid),
--             pg_get_function_result(p.oid)
--      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
--      where n.nspname = 'public'
--        and p.proname in ('resolve_current_turn','complete_prayer_turn',
--          'close_dinner_if_complete','get_prayer_session_state')
--      order by p.proname;
-- 3. Every dinner that had a leader reads as having one prayer:
--      select count(*) from public.group_verse
--      where prayer_leader_id is not null
--        and not (prayer_leader_id = any(prayed_members));
--    Must be 0.
-- 4. Walk one real dinner end to end in the rolled-back client before
--    calling the rollback done.
