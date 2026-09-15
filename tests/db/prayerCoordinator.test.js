// The client coordination layer, driven against the REAL SQL.
//
// This is the layer an earlier suite did not cover: the sequence
// TablePage.jsx actually performs -- mutate, authoritatively refresh,
// confirm the transition, and only then render or announce anything.
// That gap is where a real production bug lived, where the UI announced
// prayers the database had refused.
//
// createPrayerCoordinator() is wired here to the same PGlite database
// the scenario matrix uses, so every assertion crosses the real
// plpgsql. A thin wrapper injects transport faults (lost responses,
// offline resyncs) without faking the server's logic.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createTestDb, GROUP_ID } from './harness.mjs'
import {
  createPrayerCoordinator,
  prayerStateFromRow,
  memberPrayerState,
  describeOutcome,
  resolvePrayerLeader,
  OUTCOME,
  PRAYER_STATE
} from '../../src/lib/prayerSession.js'

let t
let ids
let coordinator
let faults

/** Supabase-shaped rpc backed by the real database. */
function makeRpc(testDb) {
  return async function rpc(name, args) {
    if (faults.failNext) {
      const mode = faults.failNext
      faults.failNext = null
      if (mode === 'before') {
        return { data: null, error: new Error('network unreachable') }
      }
      if (mode === 'after') {
        // The write COMMITTED and the response was lost coming back --
        // indistinguishable from a failure, from the client.
        await runRpc(testDb, name, args)
        return { data: null, error: new Error('socket closed') }
      }
    }
    if (faults.failResync && name === 'get_prayer_session_state') {
      faults.failResync = false
      return { data: null, error: new Error('resync offline') }
    }
    try {
      return { data: [await runRpc(testDb, name, args)], error: null }
    } catch (err) {
      return { data: null, error: err }
    }
  }
}

async function runRpc(testDb, name, args) {
  const keys = Object.keys(args)
  const params = keys.map((k, i) => `${k} => $${i + 1}`).join(', ')
  const res = await testDb.db.query(
    `select * from public.${name}(${params})`,
    keys.map(k => args[k])
  )
  return res.rows[0]
}

const NAMES = ['Steve', 'Kendyl', 'Mandy', 'Avery', 'Jude']
const nameFor = id => {
  const i = ids.indexOf(id)
  return i === -1 ? 'Someone' : NAMES[i]
}

async function setup(count = 4) {
  await t.seedDinners(20)
  await t.startAtDay0()
  ids = await t.seedGroup({ count })
  coordinator = createPrayerCoordinator({ rpc: makeRpc(t), groupId: GROUP_ID })
  await coordinator.loadSession()
  return ids
}

beforeEach(async () => {
  t = await createTestDb()
  faults = { failNext: null, failResync: false }
})
afterEach(async () => { await t.close() })

describe('mutate -> authoritative refresh -> confirm', () => {
  it('a recorded prayer completes the dinner and names the NEXT DINNER\'s leader', async () => {
    const [steve, kendyl] = await setup(4)
    const res = await coordinator.recordPrayer(steve)

    expect(res.outcome).toBe(OUTCOME.RECORDED)
    expect(res.state.prayerLeaderId).toBe(steve)
    expect(res.state.prayerComplete).toBe(true)
    // No second turn tonight -- the correction, visible at the client.
    expect(res.state.currentPrayerId).toBeNull()
    expect(res.state.nextLeaderId).toBe(kendyl)
    expect(describeOutcome(res, nameFor))
      .toBe('Steve led prayer tonight. Kendyl is up next time. 🙏')
  })

  it('NEVER announces a prayer the database refused', async () => {
    const [steve, kendyl] = await setup(4)
    await coordinator.recordPrayer(steve)

    // A second device that never saw that still believes it is Steve's
    // turn. It must not claim to have recorded anything.
    const stale = await coordinator.recordPrayer(steve)
    expect(stale.outcome).toBe(OUTCOME.ALREADY)  // this device did do it

    // A device that did NOT cause it gets no credit at all.
    const other = createPrayerCoordinator({ rpc: makeRpc(t), groupId: GROUP_ID })
    const refused = await other.recordPrayer(steve)
    expect(refused.outcome).toBe(OUTCOME.REFUSED)
    expect(refused.state.prayerLeaderId).toBe(steve)
    const msg = describeOutcome(refused, nameFor)
    expect(msg).not.toMatch(/led prayer tonight\. Kendyl is up next/)
    expect(msg).toBe('Steve already led prayer tonight. 🙏')
    void kendyl
  })

  it('a stale device naming last night\'s leader is refused', async () => {
    const [steve, kendyl] = await setup(4)
    await coordinator.recordPrayer(steve)
    await t.nextDay()
    await coordinator.loadSession()

    const stale = await coordinator.recordPrayer(steve)
    expect(stale.outcome).toBe(OUTCOME.REFUSED)
    expect(stale.state.prayerLeaderId).toBeNull()
    expect(stale.state.currentPrayerId).toBe(kendyl)
    expect(describeOutcome(stale, nameFor))
      .toBe('The table has already moved on — Kendyl is leading tonight.')
  })

  it('a double tap is benign and reports ALREADY, not success and not an error', async () => {
    const [steve, kendyl] = await setup(4)
    const first = await coordinator.recordPrayer(steve)
    const second = await coordinator.recordPrayer(steve)
    expect(first.outcome).toBe(OUTCOME.RECORDED)
    expect(second.outcome).toBe(OUTCOME.ALREADY)
    expect(second.state.prayerLeaderId).toBe(steve)
    expect(second.state.nextLeaderId).toBe(kendyl)
  })

  it('two devices recording the same leader: only the winner claims it', async () => {
    const [steve, kendyl] = await setup(4)
    const one = createPrayerCoordinator({ rpc: makeRpc(t), groupId: GROUP_ID })
    const two = createPrayerCoordinator({ rpc: makeRpc(t), groupId: GROUP_ID })

    const seenByBoth = (await one.resync()).currentPrayerId
    expect(seenByBoth).toBe(steve)

    const first = await one.recordPrayer(seenByBoth)
    const second = await two.recordPrayer(seenByBoth)

    expect(first.outcome).toBe(OUTCOME.RECORDED)
    expect(second.outcome).toBe(OUTCOME.REFUSED)
    expect(second.state.prayerLeaderId).toBe(steve)
    expect(second.state.nextLeaderId).toBe(kendyl)   // advanced once
    expect(describeOutcome(second, nameFor)).not.toMatch(/is up next time/)
  })
})

describe('pass and restore through the coordinator', () => {
  it('passing keeps the turn and offers tonight to a volunteer', async () => {
    const [steve, kendyl] = await setup(4)
    const res = await coordinator.passTurn(steve)

    expect(res.outcome).toBe(OUTCOME.RECORDED)
    expect(res.state.passedMembers).toEqual([steve])
    expect(res.state.prayerLeaderId).toBeNull()
    expect(res.state.absentMembers).toEqual([])
    expect(res.state.prayerComplete).toBe(false)
    // Tonight can still get to prayer...
    expect(res.state.currentPrayerId).toBe(kendyl)
    // ...but the rotation still belongs to Steve.
    expect(res.state.nextLeaderId).toBe(steve)
    expect(describeOutcome(res, nameFor))
      .toBe("Steve passed tonight — Kendyl can lead if they'd like. 🙏")
  })

  it('the last eligible member passing leaves nobody, and says so', async () => {
    const [steve, kendyl] = await setup(2)
    await coordinator.passTurn(steve)
    const res = await coordinator.passTurn(kendyl)
    expect(res.outcome).toBe(OUTCOME.RECORDED)
    expect(res.state.currentPrayerId).toBeNull()
    expect(res.state.prayerComplete).toBe(false)
    expect(describeOutcome(res, nameFor))
      .toBe('Kendyl passed tonight. Kendyl leads again next time.')
  })

  it('a volunteer leading after a pass leaves the turn with the passer', async () => {
    const [steve, kendyl] = await setup(4)
    await coordinator.passTurn(steve)
    const res = await coordinator.recordPrayer(kendyl)
    expect(res.outcome).toBe(OUTCOME.RECORDED)
    expect(res.state.prayerComplete).toBe(true)
    expect(res.state.nextLeaderId).toBe(steve)
    expect(describeOutcome(res, nameFor))
      .toBe('Kendyl led prayer tonight. Steve is up next time. 🙏')
  })

  it('a stale pass is refused without claiming anything', async () => {
    const [steve, kendyl] = await setup(4)
    await coordinator.recordPrayer(steve)
    const stale = await coordinator.passTurn(steve)
    expect(stale.outcome).toBe(OUTCOME.REFUSED)
    expect(stale.state.passedMembers).toEqual([])
    void kendyl
  })

  it('restoring somebody who passed is confirmed by ABSENCE from passed_members', async () => {
    const [steve, kendyl] = await setup(4)
    await coordinator.passTurn(steve)
    const restored = await coordinator.restorePassed(steve)

    expect(restored.outcome).toBe(OUTCOME.RECORDED)
    expect(restored.state.passedMembers).toEqual([])
    expect(restored.state.currentPrayerId).toBe(steve)
    expect(restored.state.nextLeaderId).toBe(steve)
    void kendyl
  })

  it('marking absent and present are both confirmed against the real set', async () => {
    const [steve, kendyl] = await setup(4)
    const away = await coordinator.setAbsent(steve, true)
    expect(away.outcome).toBe(OUTCOME.RECORDED)
    expect(away.state.absentMembers).toEqual([steve])
    expect(away.state.currentPrayerId).toBe(kendyl)
    // An absence never moves the rotation.
    expect(away.state.nextLeaderId).toBe(steve)

    const back = await coordinator.setAbsent(steve, false)
    expect(back.outcome).toBe(OUTCOME.RECORDED)
    expect(back.state.absentMembers).toEqual([])
    expect(back.state.currentPrayerId).toBe(steve)
  })
})

describe('transport faults', () => {
  it('a mutation that never reached the server reports FAILED and changes nothing', async () => {
    const [steve] = await setup(4)
    faults.failNext = 'before'

    const res = await coordinator.recordPrayer(steve)
    expect(res.outcome).toBe(OUTCOME.FAILED)
    expect(res.state.prayerLeaderId).toBeNull()
    expect(res.state.currentPrayerId).toBe(steve)
    expect(describeOutcome(res, nameFor))
      .toBe("That didn't save. Tap it again when you're ready.")
  })

  it('a mutation that COMMITTED but lost its response self-heals on the next action', async () => {
    const [steve, kendyl] = await setup(4)
    faults.failNext = 'after'

    const lost = await coordinator.recordPrayer(steve)
    // The client cannot know it landed, so it must not claim success...
    expect(lost.outcome).toBe(OUTCOME.FAILED)
    // ...but the resync inside the failure path shows the truth.
    expect(lost.state.prayerLeaderId).toBe(steve)
    expect(lost.state.nextLeaderId).toBe(kendyl)

    // And the user's natural response -- tap again -- is safe.
    const retry = await coordinator.recordPrayer(steve)
    expect(retry.outcome).toBe(OUTCOME.ALREADY)
    expect(retry.state.prayerLeaderId).toBe(steve)
    expect(retry.state.nextLeaderId).toBe(kendyl)   // never advanced twice
  })

  it('when the resync read itself fails, the outcome is not over-claimed', async () => {
    const [steve, kendyl] = await setup(4)
    faults.failResync = true
    const res = await coordinator.recordPrayer(steve)
    // Falls back to the mutation's own server-computed row, which is
    // still enough to confirm Steve is recorded as leader.
    expect(res.outcome).toBe(OUTCOME.RECORDED)
    expect(res.state.nextLeaderId).toBe(kendyl)
  })

  it('an offline resync after an offline mutation reports FAILED without inventing state', async () => {
    const [steve] = await setup(4)
    faults.failNext = 'before'
    faults.failResync = true
    const res = await coordinator.recordPrayer(steve)
    expect(res.outcome).toBe(OUTCOME.FAILED)
    expect(res.state).toBeNull()
  })
})

describe('the Realtime mirror agrees with the server', () => {
  it('interpreting a raw row matches get_prayer_session_state exactly', async () => {
    const [steve, kendyl, mandy, avery] = await setup(4)
    const steps = [
      () => coordinator.setAbsent(mandy, true),
      () => coordinator.passTurn(steve),
      () => coordinator.setAbsent(mandy, false),
      () => coordinator.restorePassed(steve),
      () => coordinator.passTurn(steve),
      () => coordinator.recordPrayer(kendyl)
    ]

    for (const step of steps) {
      await step()
      const authoritative = await coordinator.resync()
      const fromRow = prayerStateFromRow(await t.row(), authoritative.nextLeaderId)
      expect(fromRow.currentPrayerId).toBe(authoritative.currentPrayerId)
      expect(fromRow.prayerLeaderId).toBe(authoritative.prayerLeaderId)
      expect(fromRow.prayerComplete).toBe(authoritative.prayerComplete)
      expect(fromRow.passedMembers).toEqual(authoritative.passedMembers)
      expect(fromRow.absentMembers).toEqual(authoritative.absentMembers)
    }
    void avery
  })

  it('agrees with the server across every absent/passed combination', async () => {
    // Property check over every partition of a 5-member order into
    // absent / passed / eligible. This is what stops the JS mirror
    // drifting from resolve_prayer_leader() the way the SQL itself
    // drifted before -- a drift no hand-written example set would catch.
    const order = Array.from({ length: 5 }, (_, i) =>
      `${i + 1}${i + 1}${i + 1}${i + 1}${i + 1}${i + 1}${i + 1}${i + 1}-0000-4000-8000-00000000000${i + 1}`)
    let checked = 0
    for (let mask = 0; mask < 3 ** 5; mask++) {
      const absent = [], passed = []
      for (let i = 0; i < 5; i++) {
        const slot = Math.floor(mask / 3 ** i) % 3
        if (slot === 1) absent.push(order[i])
        else if (slot === 2) passed.push(order[i])
      }
      const sql = await t.db.query(
        `select public.resolve_prayer_leader($1::uuid[], $2::uuid[], $3::uuid[]) as leader`,
        [order, absent, passed]
      )
      expect(resolvePrayerLeader(order, absent, passed)).toBe(sql.rows[0].leader)
      checked++
    }
    expect(checked).toBe(243)
  })

  it('agrees with the server on the advancement rule across every pass combination', async () => {
    // next_leader_after() IS the feature. Check the JS-visible result
    // against the SQL for every possible set of passers and every
    // possible leader.
    const order = Array.from({ length: 4 }, (_, i) =>
      `${i + 1}${i + 1}${i + 1}${i + 1}${i + 1}${i + 1}${i + 1}${i + 1}-0000-4000-8000-00000000000${i + 1}`)
    for (let mask = 0; mask < 16; mask++) {
      const passed = order.filter((_, i) => (mask >> i) & 1)
      for (const leader of order) {
        const sql = await t.db.query(
          `select public.next_leader_after($1::uuid[], $2::uuid[], $3::uuid) as next`,
          [order, passed, leader]
        )
        const expected = passed.length
          ? passed[0]
          : order[(order.indexOf(leader) + 1) % order.length]
        expect(sql.rows[0].next).toBe(expected)
      }
    }
  })

  it('a completed dinner in a raw row exposes no turn', async () => {
    const [steve] = await setup(2)
    await coordinator.recordPrayer(steve)
    const fromRow = prayerStateFromRow(await t.row())
    expect(fromRow.prayerComplete).toBe(true)
    expect(fromRow.currentPrayerId).toBeNull()
    expect(fromRow.prayerLeaderId).toBe(steve)
  })

  it('an uppercase uuid in a payload resolves to the same person', async () => {
    // Realtime payloads and RPC responses have differed in case before;
    // a naive compare would strand a dinner on somebody already done.
    const [steve, kendyl] = await setup(4)
    await coordinator.passTurn(steve)
    const row = await t.row()
    const shouty = {
      ...row,
      passed_members: row.passed_members.map(x => x.toUpperCase()),
      prayer_order: row.prayer_order.map(x => x.toUpperCase())
    }
    const state = prayerStateFromRow(shouty)
    expect(state.currentPrayerId.toLowerCase()).toBe(kendyl)
    expect(memberPrayerState(steve, state)).toBe(PRAYER_STATE.PASSED)
  })
})

describe('per-member display state', () => {
  it('classifies all four states, with LED winning over a later absence', async () => {
    const [steve, kendyl, mandy, avery] = await setup(4)
    await coordinator.passTurn(steve)
    await coordinator.setAbsent(mandy, true)
    await coordinator.recordPrayer(kendyl)
    await coordinator.setAbsent(kendyl, true)   // led, then left the table
    const state = await coordinator.resync()

    expect(memberPrayerState(kendyl, state)).toBe(PRAYER_STATE.LED)
    expect(memberPrayerState(steve, state)).toBe(PRAYER_STATE.PASSED)
    expect(memberPrayerState(mandy, state)).toBe(PRAYER_STATE.ABSENT)
    expect(memberPrayerState(avery, state)).toBe(PRAYER_STATE.PENDING)
    expect(state.prayerComplete).toBe(true)
    expect(state.currentPrayerId).toBeNull()
  })
})

describe('multi-night behaviour through the client', () => {
  it('four nights of leaders come back in rotation order', async () => {
    const [steve, kendyl, mandy, avery] = await setup(4)
    const leaders = []
    for (let night = 0; night < 5; night++) {
      if (night > 0) {
        await t.nextDay()
        await coordinator.loadSession()
      }
      const s = await coordinator.resync()
      const r = await coordinator.recordPrayer(s.currentPrayerId)
      expect(r.outcome).toBe(OUTCOME.RECORDED)
      leaders.push(r.state.prayerLeaderId)
    }
    expect(leaders).toEqual([steve, kendyl, mandy, avery, steve])
  })

  it('a pass on night two means the same person leads on night three', async () => {
    const [steve, kendyl] = await setup(4)
    await coordinator.recordPrayer(steve)

    await t.nextDay()
    let s = await coordinator.loadSession()
    expect(s.state.currentPrayerId).toBe(kendyl)
    await coordinator.passTurn(kendyl)

    await t.nextDay()
    s = await coordinator.loadSession()
    expect(s.state.currentPrayerId).toBe(kendyl)
    expect(s.state.passedMembers).toEqual([])
  })
})
