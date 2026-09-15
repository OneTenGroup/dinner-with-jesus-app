// The prayer-LEADER rotation scenario matrix, executed against the
// REAL shipping SQL in a real PostgreSQL (see harness.mjs for what that
// does and does not prove).
//
// The feature: exactly one person leads prayer per dinner, and DWJ
// remembers whose turn comes next so the family never has to.
//
//   PRAYED -> tonight complete, rotation advances to the next member
//   PASS   -> tonight stays open for a volunteer, rotation does NOT move
//   ABSENT -> skipped tonight; if a substitute leads, rotation advances
//             from the substitute
//
// Numbered scenarios map to the required matrix. [+] scenarios were
// added from the architecture.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createTestDb, leadTonight, playNights, GROUP_ID } from './harness.mjs'

let t
let ids

async function setup(count, opts = {}) {
  await t.seedDinners(opts.dinners ?? 40)
  await t.startAtDay0()
  ids = await t.seedGroup({ count, timezone: opts.timezone })
  // Tonight's dinner is opened by default, since every prayer mutation
  // requires a session to exist. Pass { open: false } to assert on the
  // no-dinner-yet state.
  if (opts.open !== false) await t.session()
  return ids
}

beforeEach(async () => { t = await createTestDb() })
afterEach(async () => { await t.close() })

describe('the cross-dinner rotation (the actual feature)', () => {
  it('1/23. four members lead on four consecutive nights, then it wraps', async () => {
    const [steve, kendyl, mandy, avery] = await setup(4)
    // Five nights, so the wrap back to Steve is proven, not assumed.
    expect(await playNights(t, 5)).toEqual([steve, kendyl, mandy, avery, steve])
  })

  it('2. Steve leads Tuesday, so Wednesday starts with Kendyl', async () => {
    const [steve, kendyl, mandy] = await setup(4)

    const tue = await t.session()
    expect(tue.current_prayer_id).toBe(steve)
    expect(tue.prayer_complete).toBe(false)

    const r = await t.led(steve)
    expect(r.recorded).toBe(true)
    expect(r.prayer_leader_id).toBe(steve)
    expect(r.prayer_complete).toBe(true)
    // Tonight offers no second turn -- the whole point of the correction.
    expect(r.current_prayer_id).toBeNull()
    expect(r.next_leader_id).toBe(kendyl)
    expect(await t.nextLeader()).toBe(kendyl)

    await t.nextDay()
    const wed = await t.session()
    expect(wed.was_created).toBe(true)
    expect(wed.current_prayer_id).toBe(kendyl)
    expect(wed.prayer_order[0]).toBe(kendyl)
    expect(wed.prayer_complete).toBe(false)
    void mandy
  })

  it('3/8. Kendyl passes Wednesday, so Thursday starts with Kendyl again', async () => {
    const [steve, kendyl, mandy] = await setup(4)
    await t.led(steve)

    await t.nextDay()
    expect((await t.session()).current_prayer_id).toBe(kendyl)

    const p = await t.pass(kendyl)
    expect(p.recorded).toBe(true)
    expect(p.passed_members).toEqual([kendyl])
    // A pass is not a prayer and not an absence.
    expect(p.prayer_leader_id).toBeNull()
    expect(p.absent_members).toEqual([])
    expect(p.prayer_complete).toBe(false)
    // The rotation has NOT moved.
    expect(p.next_leader_id).toBe(kendyl)
    expect(await t.nextLeader()).toBe(kendyl)
    // Tonight offers the next present member as a volunteer.
    expect(p.current_prayer_id).toBe(mandy)

    await t.nextDay()
    const thu = await t.session()
    expect(thu.current_prayer_id).toBe(kendyl)
    expect(thu.passed_members).toEqual([])   // a pass never carries over
  })

  it('3b. a volunteer leading after a pass still leaves the turn with the passer', async () => {
    const [steve, kendyl, mandy] = await setup(4)
    await t.pass(steve)
    expect((await t.state()).current_prayer_id).toBe(kendyl)

    const r = await t.led(kendyl)
    expect(r.recorded).toBe(true)
    expect(r.prayer_leader_id).toBe(kendyl)
    expect(r.prayer_complete).toBe(true)
    // Steve passed, so Steve keeps the turn even though Kendyl led.
    expect(r.next_leader_id).toBe(steve)

    await t.nextDay()
    expect((await t.session()).current_prayer_id).toBe(steve)
    void mandy
  })

  it('4/5. an absent leader is skipped, and the substitute advances the rotation', async () => {
    const [steve, kendyl, mandy, avery] = await setup(4)
    // Get to Mandy's night.
    await t.led(steve)
    await t.nextDay(); await t.session(); await t.led(kendyl)
    await t.nextDay()
    expect((await t.session()).current_prayer_id).toBe(mandy)

    // Mandy is not at dinner.
    const a = await t.setAbsent(mandy, true)
    expect(a.recorded).toBe(true)
    expect(a.current_prayer_id).toBe(avery)      // next present member leads
    expect(a.prayer_complete).toBe(false)
    expect(a.prayer_leader_id).toBeNull()
    // Attendance alone must never move the rotation.
    expect(a.next_leader_id).toBe(mandy)

    const r = await t.led(avery)
    expect(r.recorded).toBe(true)
    // Rotation advances from AVERY, so Mandy's turn really was skipped.
    expect(r.next_leader_id).toBe(steve)

    await t.nextDay()
    expect((await t.session()).current_prayer_id).toBe(steve)
  })

  it('6. several consecutive absent members are all skipped', async () => {
    const [steve, kendyl, mandy, avery] = await setup(4)
    await t.setAbsent(steve, true)
    await t.setAbsent(kendyl, true)
    const s = await t.setAbsent(mandy, true)
    expect(s.current_prayer_id).toBe(avery)

    const r = await t.led(avery)
    expect(r.recorded).toBe(true)
    // Wraps past the end of the order back to Steve.
    expect(r.next_leader_id).toBe(steve)
  })

  it('7. everyone absent: nobody leads and the rotation does not move', async () => {
    const [steve, kendyl] = await setup(3)
    const before = await t.nextLeader()
    for (const m of ids) await t.setAbsent(m, true)

    const s = await t.state()
    expect(s.current_prayer_id).toBeNull()
    expect(s.prayer_complete).toBe(false)
    expect(s.prayer_leader_id).toBeNull()
    expect(await t.nextLeader()).toBe(before)

    // Tomorrow Steve is still owed his turn.
    await t.nextDay()
    expect((await t.session()).current_prayer_id).toBe(steve)
    void kendyl
  })

  it('[+] everyone passes: nobody leads, and the first passer keeps the turn', async () => {
    const [steve, kendyl, mandy] = await setup(3)
    await t.pass(steve)
    await t.pass(kendyl)
    const last = await t.pass(mandy)

    expect(last.passed_members).toEqual([steve, kendyl, mandy])
    expect(last.current_prayer_id).toBeNull()
    expect(last.prayer_complete).toBe(false)     // no leader, so not complete
    expect(last.next_leader_id).toBe(steve)

    await t.nextDay()
    expect((await t.session()).current_prayer_id).toBe(steve)
  })

  it('[+] absent then passed: the absence is skipped, the pass keeps the turn', async () => {
    const [steve, kendyl, mandy] = await setup(3)
    await t.setAbsent(steve, true)
    expect((await t.state()).current_prayer_id).toBe(kendyl)
    await t.pass(kendyl)

    const r = await t.led(mandy)
    expect(r.recorded).toBe(true)
    // Kendyl passed, so Kendyl keeps the turn; Steve's absence cost him his.
    expect(r.next_leader_id).toBe(kendyl)
  })

  it('18. solo member: leads every night, and the rotation stays on them', async () => {
    const [solo] = await setup(1)
    expect(await playNights(t, 3)).toEqual([solo, solo, solo])
    expect(await t.nextLeader()).toBe(solo)
  })

  it('[+] two members alternate cleanly', async () => {
    const [a, b] = await setup(2)
    expect(await playNights(t, 4)).toEqual([a, b, a, b])
  })
})

describe('tonight has exactly one leader', () => {
  it('[+] once somebody leads, no further turn is offered tonight', async () => {
    const [steve, kendyl] = await setup(4)
    const r = await t.led(steve)
    expect(r.current_prayer_id).toBeNull()
    expect(r.prayer_complete).toBe(true)

    // Not through a reload either.
    const s = await t.session()
    expect(s.current_prayer_id).toBeNull()
    expect(s.prayer_leader_id).toBe(steve)
    // Kendyl is next TIME, not next tonight.
    expect(s.next_leader_id).toBe(kendyl)
  })

  it('[+] a second member can never be recorded as tonight\'s leader', async () => {
    const [steve, kendyl] = await setup(4)
    await t.led(steve)
    const second = await t.led(kendyl)
    expect(second.recorded).toBe(false)
    expect(second.prayer_leader_id).toBe(steve)
    expect(await t.nextLeader()).toBe(kendyl)   // advanced exactly once
  })

  it('[+] the rotation advances exactly once per dinner', async () => {
    const [steve, kendyl] = await setup(4)
    await t.led(steve)
    const after = await t.nextLeader()
    for (let i = 0; i < 4; i++) await t.led(steve)
    expect(await t.nextLeader()).toBe(after)
    expect(after).toBe(kendyl)
  })

  it('22. a completed dinner cannot be reopened by attendance changes', async () => {
    const [steve, kendyl] = await setup(3)
    await t.led(steve)

    await t.setAbsent(kendyl, true)
    let s = await t.state()
    expect(s.prayer_complete).toBe(true)
    expect(s.current_prayer_id).toBeNull()

    s = await t.setAbsent(kendyl, false)
    expect(s.prayer_complete).toBe(true)
    expect(s.current_prayer_id).toBeNull()
    expect(s.prayer_leader_id).toBe(steve)
  })

  it('[+] a completed dinner cannot be reopened by a pass or un-pass', async () => {
    const [steve, kendyl] = await setup(3)
    await t.led(steve)
    const p = await t.pass(kendyl)
    expect(p.recorded).toBe(false)
    expect(p.passed_members).toEqual([])
    expect(p.prayer_complete).toBe(true)
  })

  it('[+] the member who led can never also be marked as having passed', async () => {
    const [steve] = await setup(3)
    await t.led(steve)
    const r = await t.setPassed(steve, true)
    expect(r.recorded).toBe(false)
    expect(r.passed_members).toEqual([])
    expect(r.prayer_leader_id).toBe(steve)
  })
})

describe('attendance and declining, kept distinct', () => {
  it('10. an absent member who returns before anybody leads reclaims the turn', async () => {
    const [steve, kendyl] = await setup(3)
    await t.setAbsent(steve, true)
    expect((await t.state()).current_prayer_id).toBe(kendyl)

    const back = await t.setAbsent(steve, false)
    expect(back.current_prayer_id).toBe(steve)   // exact original place
    expect(back.prayer_complete).toBe(false)

    const r = await t.led(steve)
    expect(r.recorded).toBe(true)
    expect(r.next_leader_id).toBe(kendyl)
  })

  it('9. a pass persists across close and reopen of the dinner', async () => {
    const [steve, kendyl] = await setup(3)
    await t.pass(steve)

    // "Close and reopen" is a fresh session load.
    for (let reopen = 0; reopen < 3; reopen++) {
      const s = await t.session()
      expect(s.was_created).toBe(false)
      expect(s.passed_members).toEqual([steve])
      expect(s.current_prayer_id).toBe(kendyl)
      expect(s.prayer_complete).toBe(false)
      expect(s.next_leader_id).toBe(steve)
    }
  })

  it('[+] somebody who passed can be put back into tonight\'s reckoning', async () => {
    const [steve, kendyl] = await setup(3)
    await t.pass(steve)
    const restored = await t.setPassed(steve, false)
    expect(restored.recorded).toBe(true)
    expect(restored.passed_members).toEqual([])
    expect(restored.current_prayer_id).toBe(steve)

    const r = await t.led(steve)
    expect(r.recorded).toBe(true)
    // No pass remains, so the rotation advances normally from Steve.
    expect(r.next_leader_id).toBe(kendyl)
  })

  it('[+] passing is idempotent and never duplicates', async () => {
    const [steve] = await setup(3)
    await t.pass(steve)
    const again = await t.pass(steve)
    expect(again.recorded).toBe(false)
    expect(again.passed_members).toEqual([steve])
  })

  it('[+] marking absent is idempotent and reports recorded honestly', async () => {
    const [steve] = await setup(3)
    expect((await t.setAbsent(steve, true)).recorded).toBe(true)
    const again = await t.setAbsent(steve, true)
    expect(again.recorded).toBe(true)          // end state matches request
    expect(again.absent_members).toEqual([steve])
  })

  it('[+] a member who led then leaves the table still reads as the leader', async () => {
    const [steve, kendyl] = await setup(3)
    await t.led(steve)
    const r = await t.setAbsent(steve, true)
    expect(r.prayer_leader_id).toBe(steve)
    expect(r.absent_members).toEqual([steve])
    expect(r.prayer_complete).toBe(true)
    expect(await t.nextLeader()).toBe(kendyl)
  })
})

describe('devices, taps and races', () => {
  it('11. a double tap records one leader and advances the rotation once', async () => {
    const [steve, kendyl] = await setup(3)
    const first = await t.led(steve)
    const second = await t.led(steve)
    expect(first.recorded).toBe(true)
    expect(second.recorded).toBe(false)
    expect(second.prayer_leader_id).toBe(steve)
    expect(await t.nextLeader()).toBe(kendyl)
  })

  it('12/20. a stale second device cannot record anything', async () => {
    const [steve, kendyl, mandy] = await setup(3)
    // Both devices resolved the same leader before either acted.
    const deviceOneSaw = (await t.state()).current_prayer_id
    const deviceTwoSaw = (await t.state()).current_prayer_id
    expect(deviceOneSaw).toBe(steve)

    const first = await t.led(deviceOneSaw)
    const second = await t.led(deviceTwoSaw)
    expect(first.recorded).toBe(true)
    expect(second.recorded).toBe(false)
    expect(second.prayer_leader_id).toBe(steve)
    expect(second.prayer_complete).toBe(true)
    expect(await t.nextLeader()).toBe(kendyl)
    void mandy
  })

  it('[+] a device that missed a night cannot record last night\'s leader today', async () => {
    const [steve, kendyl] = await setup(3)
    await t.led(steve)
    await t.nextDay()
    await t.session()
    // Stale device still believes it is Steve's turn.
    const stale = await t.led(steve)
    expect(stale.recorded).toBe(false)
    expect(stale.prayer_leader_id).toBeNull()
    expect(stale.current_prayer_id).toBe(kendyl)
  })

  it('[+] a null or mismatched expected leader never records', async () => {
    const [steve, kendyl] = await setup(3)
    expect((await t.led(null)).recorded).toBe(false)
    expect((await t.led(kendyl)).recorded).toBe(false)   // not her turn
    const s = await t.state()
    expect(s.prayer_leader_id).toBeNull()
    expect(s.current_prayer_id).toBe(steve)
  })

  it('[+] a stale pass records nothing', async () => {
    const [steve, kendyl] = await setup(3)
    await t.led(steve)
    const stale = await t.pass(steve)
    expect(stale.recorded).toBe(false)
    expect(stale.passed_members).toEqual([])
    void kendyl
  })

  it('19/24. one shared phone runs a whole week; nobody else needs the app', async () => {
    const [steve, kendyl, mandy] = await setup(3)
    await t.actAs(steve)   // only Steve's device is ever used
    const leaders = await playNights(t, 3)
    expect(leaders).toEqual([steve, kendyl, mandy])
    expect(t.currentActor).toBe(steve)
    // Kendyl and Mandy led without ever authenticating.
  })

  it('20b. different members\' devices record different nights', async () => {
    const [steve, kendyl, mandy] = await setup(3)
    await t.actAs(mandy)
    expect((await t.led(steve)).recorded).toBe(true)
    await t.nextDay(); await t.session()
    await t.actAs(steve)
    expect((await t.led(kendyl)).recorded).toBe(true)
    await t.nextDay(); await t.session()
    await t.actAs(kendyl)
    expect((await t.led(mandy)).recorded).toBe(true)
  })

  it('[+] a non-member and an unauthenticated caller are both refused', async () => {
    const [steve] = await setup(3)
    await t.actAs('dddddddd-0000-4000-8000-000000000009')
    await expect(t.led(steve)).rejects.toThrow(/Not a member of this group/)

    await t.db.exec(`set req.uid = ''`)
    await expect(t.led(steve)).rejects.toThrow(/Not authenticated/)

    await t.actAs(steve)
    expect((await t.state()).prayer_leader_id).toBeNull()
  })
})

describe('persistence, resync and date boundaries', () => {
  it('13. refreshing never changes who is leading', async () => {
    const [steve, kendyl] = await setup(3)
    for (let i = 0; i < 3; i++) {
      const s = await t.session()
      expect(s.current_prayer_id).toBe(steve)
      expect(s.was_created).toBe(false)   // setup() already opened it
    }
    await t.led(steve)
    for (let i = 0; i < 3; i++) {
      const s = await t.session()
      expect(s.prayer_complete).toBe(true)
      expect(s.prayer_leader_id).toBe(steve)
      expect(s.next_leader_id).toBe(kendyl)
    }
  })

  it('14/15. resync is read-only, so background/foreground and realtime failure are safe', async () => {
    const [steve, kendyl] = await setup(3)
    await t.session()
    const before = await t.row()
    // The resync path a locked phone or a dead channel triggers.
    const a = await t.state()
    const b = await t.state()
    const after = await t.row()
    expect(a.current_prayer_id).toBe(steve)
    expect(b.current_prayer_id).toBe(steve)
    expect(after).toEqual(before)     // nothing mutated

    // A device that missed every event still reads the truth.
    await t.led(steve)
    const s = await t.state()
    expect(s.prayer_complete).toBe(true)
    expect(s.prayer_leader_id).toBe(steve)
    expect(s.next_leader_id).toBe(kendyl)
    expect(s.session_exists).toBe(true)
  })

  it('[+] resync reports honestly when no dinner exists yet, and creates nothing', async () => {
    const [steve] = await setup(2, { open: false })
    const s = await t.state()
    expect(s.session_exists).toBe(false)
    expect(s.session_id).toBeNull()
    expect(s.current_prayer_id).toBeNull()
    expect(s.prayer_complete).toBe(false)
    // It still knows who is due to lead, from the remembered rotation.
    expect(await t.row()).toBeUndefined()
    void steve
  })

  it('21. the dinner date turns over at 4am local, not midnight', async () => {
    const [steve, kendyl] = await setup(2, { timezone: 'America/Chicago' })
    await t.setNow('2026-09-16T08:30:00Z')     // 03:30 CDT, still the 15th
    const late = await t.session()
    expect(late.current_prayer_id).toBe(steve)
    await t.led(steve)

    await t.setNow('2026-09-16T09:30:00Z')     // 04:30 CDT, a new dinner
    const next = await t.session()
    expect(String(next.verse_date)).not.toBe(String(late.verse_date))
    expect(next.was_created).toBe(true)
    expect(next.current_prayer_id).toBe(kendyl)
    expect(next.prayer_complete).toBe(false)
  })

  it('[+] an abandoned dinner does not bleed into the next, and costs nobody their turn', async () => {
    const [steve] = await setup(3)
    const day1 = await t.session()
    await t.pass(steve)                 // nobody leads tonight
    const abandoned = await t.row()

    await t.nextDay()
    const day2 = await t.session()
    expect(day2.session_id).not.toBe(day1.session_id)
    expect(day2.passed_members).toEqual([])
    // Steve passed, so Steve is still due.
    expect(day2.current_prayer_id).toBe(steve)

    const stillThere = await t.rowFor(abandoned.verse_date)
    expect(stillThere.prayer_leader_id).toBeNull()
    expect(stillThere.passed_members).toEqual([steve])
  })

  it('[+] two groups on the same night never see each other\'s rotation', async () => {
    const [a] = await setup(2)
    const other = 'bbbbbbbb-0000-4000-8000-000000000002'
    await t.db.query(
      `insert into public.groups (id, name, owner_id, rotation_cycle_started_at, created_at)
       values ($1, 'Other', $2, now() - interval '60 days', now() - interval '60 days')`,
      [other, 'eeeeeeee-0000-4000-8000-000000000001']
    )
    await t.db.query(
      `insert into public.profiles (id, name, group_id) values ($1, 'O1', $2)`,
      ['eeeeeeee-0000-4000-8000-000000000001', other]
    )
    await t.actAs('eeeeeeee-0000-4000-8000-000000000001')
    await t.session(other)
    await t.led('eeeeeeee-0000-4000-8000-000000000001', other)

    await t.actAs(a)
    const mine = await t.state()
    expect(mine.prayer_leader_id).toBeNull()
    expect(mine.current_prayer_id).toBe(a)
  })
})

describe('membership changes', () => {
  it('16. a member who joins mid-dinner waits for the next dinner', async () => {
    const [steve, kendyl, mandy] = await setup(3)
    await t.pass(steve)                    // the dinner has now started
    const late = await t.addMember(9)

    const s = await t.session()
    expect(s.prayer_order).toEqual([steve, kendyl, mandy])
    expect(s.prayer_order).not.toContain(late)
    expect(s.current_prayer_id).toBe(kendyl)

    await t.led(kendyl)
    await t.nextDay()
    const tomorrow = await t.session()
    // Steve passed so he leads again, but the new member is now in the
    // order and will get their turn in due course.
    expect(tomorrow.prayer_order).toContain(late)
    expect(tomorrow.current_prayer_id).toBe(steve)
  })

  it('16b. a member who joins before any activity is included tonight', async () => {
    const [steve, kendyl] = await setup(2)
    const late = await t.addMember(9)
    const s = await t.session()
    expect(s.prayer_order).toEqual([steve, kendyl, late])
    expect(s.current_prayer_id).toBe(steve)
  })

  it('17. a member removed mid-dinner is dropped from the order immediately', async () => {
    const [steve, kendyl, mandy] = await setup(3)
    await t.setAbsent(steve, true)
    expect((await t.state()).current_prayer_id).toBe(kendyl)

    await t.removeMember(kendyl)           // fires the reconcile trigger

    const s = await t.state()
    expect(s.prayer_order).toEqual([steve, mandy])
    expect(s.prayer_order).not.toContain(kendyl)
    // Never stranded on somebody the client cannot even name.
    expect(s.current_prayer_id).toBe(mandy)
    expect(s.prayer_complete).toBe(false)
  })

  it('17b. removing a member never advances or consumes the rotation', async () => {
    const [steve, kendyl] = await setup(3)
    const before = await t.nextLeader()
    await t.removeMember(kendyl)
    const s = await t.state()
    expect(s.prayer_complete).toBe(false)
    expect(s.current_prayer_id).toBe(steve)
    expect(await t.nextLeader()).toBe(before)
  })

  it('17c. removing the member whose turn it is hands tonight to the next one', async () => {
    const [steve, kendyl] = await setup(3)
    expect((await t.session()).current_prayer_id).toBe(steve)
    // Act as somebody who stays in the group -- removing the caller
    // would (correctly) fail every later call's own membership check.
    await t.actAs(kendyl)
    await t.removeMember(steve)

    const s = await t.state()
    expect(s.current_prayer_id).toBe(kendyl)
    // The next leader the client is shown can no longer be a
    // non-member. The raw groups column is still NULL here, because
    // this group has not completed a dinner yet -- effective_next_leader
    // resolves that to the member the rotation would actually offer.
    expect(s.next_leader_id).toBe(kendyl)
    expect(await t.nextLeader()).toBeNull()

    const r = await t.led(kendyl)
    expect(r.recorded).toBe(true)
  })

  it('[+] a departed member is purged from every identity set', async () => {
    const [steve, kendyl, mandy] = await setup(3)
    await t.pass(steve)
    await t.setAbsent(kendyl, true)
    await t.removeMember(steve)
    await t.removeMember(kendyl)

    const row = await t.row()
    expect(row.passed_members).toEqual([])
    expect(row.absent_members).toEqual([])
    expect(row.prayer_order).toEqual([mandy])
  })

  it('[+] a dinner that already has a leader is never rewritten by a later change', async () => {
    const [steve, kendyl] = await setup(3)
    await t.led(steve)
    const before = await t.row()
    await t.removeMember(kendyl)
    const after = await t.rowFor(before.verse_date)
    expect(after.prayer_order).toEqual(before.prayer_order)
    expect(after.prayer_leader_id).toBe(steve)
  })
})

describe('invariants that must hold no matter what', () => {
  it('[+] rotation_advanced always mirrors "a leader was recorded"', async () => {
    const [steve, kendyl] = await setup(3)
    const check = async () => {
      const row = await t.row()
      expect(row.rotation_advanced).toBe(row.prayer_leader_id !== null)
    }
    await t.session(); await check()
    await t.pass(steve); await check()
    await t.setAbsent(kendyl, true); await check()
    await t.setAbsent(kendyl, false); await check()
    await t.led(kendyl); await check()
  })

  it('[+] the superseded multi-turn columns are never written', async () => {
    const [steve, kendyl] = await setup(3)
    await t.session()
    await t.pass(steve)
    await t.led(kendyl)
    const row = await t.row()
    // prayed_members / prayer_turns_completed belonged to the abandoned
    // model. They must stay at their defaults, not quietly accumulate.
    expect(row.prayed_members).toEqual([])
    expect(row.prayer_turns_completed).toBe(0)
  })

  it('[+] the remembered next leader is always a current member', async () => {
    const four = await setup(4)
    for (let n = 0; n < 4; n++) {
      if (n > 0) await t.nextDay()
      await leadTonight(t)
      expect(four).toContain(await t.nextLeader())
    }
    await t.removeMember(await t.nextLeader())
    expect(four).toContain(await t.nextLeader())
  })

  it('[+] nobody leads twice before everybody has had a turn', async () => {
    const five = await setup(5)
    const leaders = await playNights(t, 5)
    expect(new Set(leaders).size).toBe(5)
    expect([...leaders].sort()).toEqual([...five].sort())
  })

  it('[+] the old multi-turn resolvers are gone from the database', async () => {
    await setup(2)
    const res = await t.db.query(
      `select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public'
         and p.proname in ('resolve_current_turn','complete_prayer_turn','close_dinner_if_complete')`
    )
    // Leaving a second resolver with the old semantics in place is how
    // this codebase regressed before.
    expect(res.rows).toEqual([])
  })

  it('[+] the migration chain is idempotent: re-applying is harmless', async () => {
    const [steve, kendyl] = await setup(3)
    await t.pass(steve)
    // Re-running the LATEST migration is the guarantee that matters: a
    // retried or repeated deploy must be harmless. Replaying a
    // SUPERSEDED migration on top of a newer one is not something a
    // forward-only migration sequence ever does, and would legitimately
    // fail on the return types the newer file deliberately changed.
    await t.db.exec(t.migrationSql[t.migrationSql.length - 1])
    const s = await t.state()
    expect(s.passed_members).toEqual([steve])
    expect(s.current_prayer_id).toBe(kendyl)
    expect((await t.led(kendyl)).recorded).toBe(true)
  })

  it('[+] an archived table rejects every prayer mutation', async () => {
    const [steve] = await setup(2)
    await t.session()
    await t.db.query(`update public.groups set archived_at = now() where id = $1`, [GROUP_ID])
    await expect(t.led(steve)).rejects.toThrow(/deleted/)
    await expect(t.pass(steve)).rejects.toThrow(/deleted/)
    await expect(t.setAbsent(steve, true)).rejects.toThrow(/deleted/)
    await expect(t.state()).rejects.toThrow(/deleted/)
  })

  it('[+] a non-member of the table can never be marked absent or passed', async () => {
    await setup(2)
    await t.session()
    const outsider = 'dddddddd-0000-4000-8000-000000000009'
    await expect(t.setAbsent(outsider, true)).rejects.toThrow(/not a member of this table/i)
    await expect(t.setPassed(outsider, true)).rejects.toThrow(/not a member of this table/i)
  })
})
