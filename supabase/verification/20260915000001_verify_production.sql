-- PRODUCTION VERIFICATION for 20260915000001 (one prayer leader per dinner).
--
-- Exercises the REAL live production functions against a throwaway
-- group, then guarantees zero residue: the whole thing runs in one
-- transaction which is ALWAYS aborted by a final RAISE, so nothing is
-- ever committed -- no cleanup step that could be forgotten or fail
-- halfway. The final exception message carries the results.
--
-- auth.uid() is driven by request.jwt.claims, so every call goes
-- through the same authentication and membership checks a real device
-- does, including assert_prayer_member().
--
-- SIMULATING SUCCESSIVE NIGHTS
-- canonical_dinner_date() reads now(), which cannot be moved in
-- production. A "next dinner" is therefore simulated by deleting the
-- throwaway group's dinner row and calling
-- get_or_create_tonight_session() again: the fresh session is built
-- from groups.next_prayer_user_id exactly as a real new night would be,
-- which is precisely the cross-dinner behaviour under test.
do $$
declare
  gA uuid := '0a000000-0000-4000-8000-0000000000aa';
  gS uuid := '0a000000-0000-4000-8000-0000000000bb';
  steve  uuid := '0e000000-0000-4000-8000-000000000001';
  kendyl uuid := '0e000000-0000-4000-8000-000000000002';
  mandy  uuid := '0e000000-0000-4000-8000-000000000003';
  avery  uuid := '0e000000-0000-4000-8000-000000000004';
  solo   uuid := '0e000000-0000-4000-8000-000000000005';
  log text := '';
  s record;
  r record;
  leaders uuid[] := '{}';
  guard int;
  failed text := null;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', steve)::text, true);
  perform set_config('request.jwt.claim.sub', steve::text, true);
  if auth.uid() <> steve then
    raise exception 'FAIL: auth.uid() did not take effect (got %)', auth.uid();
  end if;

  -- groups.owner_id references auth.users, so the throwaway members
  -- need auth rows. Safe: the final RAISE aborts this transaction, so
  -- these are never committed either. The handle_new_user trigger
  -- creates their profiles, which are then pointed at the test groups.
  insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at)
  select '00000000-0000-0000-0000-000000000000'::uuid, u.id,
         'authenticated', 'authenticated',
         'zz-leader-' || u.id || '@invalid.test', now(), now()
  from (values (steve),(kendyl),(mandy),(avery),(solo)) as u(id);

  insert into public.groups (id, name, owner_id, timezone, invite_code)
  values (gA, 'ZZ Leader A', steve, 'America/Chicago', 'ZZLEDA');
  update public.profiles set name='ZZ Steve',  group_id=gA, created_at=now()-interval '4 min' where id=steve;
  update public.profiles set name='ZZ Kendyl', group_id=gA, created_at=now()-interval '3 min' where id=kendyl;
  update public.profiles set name='ZZ Mandy',  group_id=gA, created_at=now()-interval '2 min' where id=mandy;
  update public.profiles set name='ZZ Avery',  group_id=gA, created_at=now()-interval '1 min' where id=avery;

  -- ---------- NIGHT 1: Steve leads ----------
  select * into s from public.get_or_create_tonight_session(gA);
  if not s.was_created then raise exception 'FAIL 1a: session not created'; end if;
  if s.prayer_order <> array[steve,kendyl,mandy,avery] then
    raise exception 'FAIL 1a: roster %', s.prayer_order;
  end if;
  if s.current_prayer_id <> steve or s.prayer_complete or s.prayer_leader_id is not null then
    raise exception 'FAIL 1a: %', row_to_json(s);
  end if;
  -- A group with no completed dinner still knows who is due.
  if s.next_leader_id <> steve then
    raise exception 'FAIL 1a: effective next leader %', s.next_leader_id;
  end if;
  log := log || ' [1 tonight has ONE named leader OK]';

  select * into r from public.record_prayer_leader(gA, steve);
  if not r.recorded or r.prayer_leader_id <> steve or not r.prayer_complete then
    raise exception 'FAIL 1b: %', row_to_json(r);
  end if;
  -- THE correction: no second turn is offered tonight.
  if r.current_prayer_id is not null then
    raise exception 'FAIL 1b: a second turn was offered tonight: %', row_to_json(r);
  end if;
  if r.next_leader_id <> kendyl then
    raise exception 'FAIL 1b: next leader %', r.next_leader_id;
  end if;
  log := log || ' [1 PRAYED completes the dinner, no second turn OK]';

  -- Double tap and a stale device must both change nothing.
  select * into r from public.record_prayer_leader(gA, steve);
  if r.recorded then raise exception 'FAIL 1c double tap recorded'; end if;
  select * into r from public.record_prayer_leader(gA, kendyl);
  if r.recorded or r.prayer_leader_id <> steve then
    raise exception 'FAIL 1c stale device: %', row_to_json(r);
  end if;
  if (select g.next_prayer_user_id from public.groups g where g.id=gA) <> kendyl then
    raise exception 'FAIL 1c rotation advanced more than once';
  end if;
  log := log || ' [1 double-tap and stale device both refused OK]';

  -- Completion persists across reloads and is not reopened by attendance.
  select * into s from public.get_or_create_tonight_session(gA);
  if s.was_created or not s.prayer_complete or s.current_prayer_id is not null then
    raise exception 'FAIL 1d reload: %', row_to_json(s);
  end if;
  select * into r from public.set_member_absent(gA, kendyl, true);
  if not r.prayer_complete or r.current_prayer_id is not null then
    raise exception 'FAIL 1d reopened by absence: %', row_to_json(r);
  end if;
  select * into r from public.set_member_absent(gA, kendyl, false);
  if not r.prayer_complete then raise exception 'FAIL 1d reopened: %', row_to_json(r); end if;
  log := log || ' [1 completion persists, never reopened OK]';

  -- ---------- NIGHT 2: Kendyl passes, Mandy volunteers ----------
  delete from public.group_verse where group_id = gA;
  select * into s from public.get_or_create_tonight_session(gA);
  if s.current_prayer_id <> kendyl or s.prayer_order[1] <> kendyl then
    raise exception 'FAIL 2a: night 2 should start with Kendyl: %', row_to_json(s);
  end if;
  log := log || ' [2 next dinner starts with the remembered leader OK]';

  select * into r from public.pass_prayer_turn(gA, kendyl);
  if not r.recorded or r.passed_members <> array[kendyl]
     or r.prayer_leader_id is not null or r.absent_members <> '{}'::uuid[]
     or r.prayer_complete then
    raise exception 'FAIL 2b pass: %', row_to_json(r);
  end if;
  -- A pass does NOT advance the rotation, and hands tonight onward.
  if r.next_leader_id <> kendyl then
    raise exception 'FAIL 2b pass advanced the rotation: %', r.next_leader_id;
  end if;
  if r.current_prayer_id <> mandy then
    raise exception 'FAIL 2b volunteer: %', r.current_prayer_id;
  end if;
  log := log || ' [2 PASS keeps the turn and offers a volunteer OK]';

  -- The pass survives a reload.
  select * into s from public.get_or_create_tonight_session(gA);
  if s.passed_members <> array[kendyl] or s.current_prayer_id <> mandy
     or s.next_leader_id <> kendyl then
    raise exception 'FAIL 2c pass did not persist: %', row_to_json(s);
  end if;
  log := log || ' [2 pass persists across reopen OK]';

  select * into r from public.record_prayer_leader(gA, mandy);
  if not r.recorded or not r.prayer_complete or r.prayer_leader_id <> mandy then
    raise exception 'FAIL 2d volunteer led: %', row_to_json(r);
  end if;
  -- Kendyl passed, so Kendyl keeps the turn even though Mandy led.
  if r.next_leader_id <> kendyl then
    raise exception 'FAIL 2d volunteer consumed the passer turn: %', r.next_leader_id;
  end if;
  log := log || ' [2 volunteer leads, passer keeps the turn OK]';

  -- ---------- NIGHT 3: Kendyl absent, Mandy substitutes ----------
  delete from public.group_verse where group_id = gA;
  select * into s from public.get_or_create_tonight_session(gA);
  if s.current_prayer_id <> kendyl then
    raise exception 'FAIL 3a: Kendyl should lead again: %', row_to_json(s);
  end if;

  select * into r from public.set_member_absent(gA, kendyl, true);
  if not r.recorded or r.current_prayer_id <> mandy or r.prayer_complete
     or r.prayer_leader_id is not null then
    raise exception 'FAIL 3b absent: %', row_to_json(r);
  end if;
  -- Attendance alone must never move the rotation.
  if r.next_leader_id <> kendyl then
    raise exception 'FAIL 3b absence moved the rotation: %', r.next_leader_id;
  end if;
  log := log || ' [3 ABSENT skips to the next present member OK]';

  -- A member who returns before anybody leads reclaims the turn.
  select * into r from public.set_member_absent(gA, kendyl, false);
  if r.current_prayer_id <> kendyl then
    raise exception 'FAIL 3c restore: %', row_to_json(r);
  end if;
  log := log || ' [3 restored member reclaims the turn OK]';

  select * into r from public.set_member_absent(gA, kendyl, true);
  select * into r from public.record_prayer_leader(gA, mandy);
  if not r.recorded or r.prayer_leader_id <> mandy then
    raise exception 'FAIL 3d substitute: %', row_to_json(r);
  end if;
  -- Nobody passed, so the rotation advances from the SUBSTITUTE --
  -- Kendyl's absent turn really was skipped.
  if r.next_leader_id <> avery then
    raise exception 'FAIL 3d substitute did not advance the rotation: %', r.next_leader_id;
  end if;
  log := log || ' [3 substitute advances the rotation from themselves OK]';

  -- ---------- NIGHT 4+: the full sequence wraps ----------
  delete from public.group_verse where group_id = gA;
  update public.groups set next_prayer_user_id = steve where id = gA;
  leaders := '{}';
  for guard in 1..5 loop
    delete from public.group_verse where group_id = gA;
    select * into s from public.get_or_create_tonight_session(gA);
    select * into r from public.record_prayer_leader(gA, s.current_prayer_id);
    if not r.recorded then raise exception 'FAIL 4: night % not recorded', guard; end if;
    leaders := leaders || r.prayer_leader_id;
  end loop;
  if leaders <> array[steve,kendyl,mandy,avery,steve] then
    raise exception 'FAIL 4 sequence: %', leaders;
  end if;
  log := log || ' [4 Steve->Kendyl->Mandy->Avery->Steve wraps OK]';

  -- ---------- Everyone absent, and everyone passing ----------
  delete from public.group_verse where group_id = gA;
  update public.groups set next_prayer_user_id = steve where id = gA;
  perform public.get_or_create_tonight_session(gA);
  perform public.set_member_absent(gA, steve, true);
  perform public.set_member_absent(gA, kendyl, true);
  perform public.set_member_absent(gA, mandy, true);
  select * into r from public.set_member_absent(gA, avery, true);
  if r.current_prayer_id is not null or r.prayer_complete
     or r.next_leader_id <> steve then
    raise exception 'FAIL 5 everyone absent: %', row_to_json(r);
  end if;
  log := log || ' [5 everyone absent: nobody leads, rotation held OK]';

  delete from public.group_verse where group_id = gA;
  perform public.get_or_create_tonight_session(gA);
  perform public.pass_prayer_turn(gA, steve);
  perform public.pass_prayer_turn(gA, kendyl);
  perform public.pass_prayer_turn(gA, mandy);
  select * into r from public.pass_prayer_turn(gA, avery);
  if r.current_prayer_id is not null or r.prayer_complete then
    raise exception 'FAIL 6 everyone passes: %', row_to_json(r);
  end if;
  if r.next_leader_id <> steve then
    raise exception 'FAIL 6 first passer lost the turn: %', r.next_leader_id;
  end if;
  log := log || ' [6 everyone passes: first passer keeps the turn OK]';

  -- ---------- A shared phone: the leader never needs the app ----------
  delete from public.group_verse where group_id = gA;
  update public.groups set next_prayer_user_id = kendyl where id = gA;
  perform public.get_or_create_tonight_session(gA);
  -- Steve's device records Kendyl's turn; Kendyl never authenticates.
  select * into r from public.record_prayer_leader(gA, kendyl);
  if not r.recorded or r.prayer_leader_id <> kendyl then
    raise exception 'FAIL 7 shared phone: %', row_to_json(r);
  end if;
  log := log || ' [7 any member may record the leader OK]';

  -- ---------- Solo table ----------
  insert into public.groups (id, name, owner_id, timezone, invite_code)
  values (gS, 'ZZ Leader Solo', solo, 'America/Chicago', 'ZZLEDS');
  update public.profiles set name='ZZ Solo', group_id=gS, created_at=now() where id=solo;
  perform set_config('request.jwt.claims', json_build_object('sub', solo)::text, true);
  perform set_config('request.jwt.claim.sub', solo::text, true);

  for guard in 1..3 loop
    delete from public.group_verse where group_id = gS;
    select * into s from public.get_or_create_tonight_session(gS);
    if s.current_prayer_id <> solo then
      raise exception 'FAIL 8 solo night %: %', guard, row_to_json(s);
    end if;
    select * into r from public.record_prayer_leader(gS, solo);
    if not r.recorded or r.next_leader_id <> solo then
      raise exception 'FAIL 8 solo rotation: %', row_to_json(r);
    end if;
  end loop;
  log := log || ' [8 solo table leads every night OK]';

  -- ---------- A non-member is refused ----------
  begin
    perform public.record_prayer_leader(gA, kendyl);
    failed := 'FAIL 9: a non-member was allowed to record a leader';
  exception when others then
    if sqlerrm not like '%Not a member of this group%' then
      failed := 'FAIL 9: wrong error: ' || sqlerrm;
    end if;
  end;
  if failed is not null then raise exception '%', failed; end if;
  log := log || ' [9 non-member refused OK]';

  -- ---------- The superseded columns are never written ----------
  if exists (
    select 1 from public.group_verse
    where group_id in (gA, gS)
      and (coalesce(array_length(prayed_members,1),0) > 0 or prayer_turns_completed <> 0)
  ) then
    raise exception 'FAIL 10: a superseded multi-turn column was written';
  end if;
  log := log || ' [10 superseded columns untouched OK]';

  -- ALWAYS abort. This is the cleanup: nothing above is ever committed.
  raise exception 'VERIFICATION_PASSED -->%', log;
end $$;
