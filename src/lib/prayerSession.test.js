// Subscription lifecycle and pure-helper coverage.
//
// The rotation itself is tested against real PostgreSQL in tests/db/.
// What is left here is the Realtime channel contract, which has no
// database component -- and which is where a real production failure
// lived: a channel that reported SUBSCRIBED while being torn down, on a
// device that then never learned about another phone's prayers.
import { describe, it, expect, vi } from 'vitest'
import {
  createPrayerChannel,
  createPrayerCoordinator,
  prayerStateFromRow,
  memberPrayerState,
  resolvePrayerLeader,
  normalizePrayerState,
  describeOutcome,
  PRAYER_STATE,
  OUTCOME
} from './prayerSession.js'

const STEVE = '11111111-0000-4000-8000-000000000001'
const KENDYL = '22222222-0000-4000-8000-000000000002'
const MANDY = '33333333-0000-4000-8000-000000000003'

/** Minimal stand-in for supabase's realtime client. */
function fakeSupabase() {
  const channels = []
  return {
    channels,
    removed: [],
    channel(topic) {
      const handlers = []
      const ch = {
        topic,
        handlers,
        statusCallback: null,
        on(_event, filter, cb) { handlers.push({ filter, cb }); return ch },
        subscribe(cb) { ch.statusCallback = cb; return ch }
      }
      channels.push(ch)
      return ch
    },
    removeChannel(ch) { this.removed.push(ch.topic) }
  }
}

function emit(ch, event, row) {
  for (const h of ch.handlers) {
    if (h.filter.event === event) h.cb({ new: row })
  }
}

describe('createPrayerChannel', () => {
  it('gives every subscription a unique topic, so a leave can never race a join', () => {
    // The old code named the channel group_verse:<group_id>. When the
    // effect re-ran it removed and re-created the SAME topic in one
    // tick, and the in-flight leave could tear down the fresh join
    // while .subscribe() still reported success -- silently deafening
    // that device for the rest of the night.
    const supabase = fakeSupabase()
    const first = createPrayerChannel({ supabase, groupId: 'g1', onRow() {} })
    const second = createPrayerChannel({ supabase, groupId: 'g1', onRow() {} })

    expect(first.topic).not.toBe(second.topic)
    expect(first.topic).toContain('g1')
    expect(new Set(supabase.channels.map(c => c.topic)).size).toBe(2)
  })

  it('subscribes to this group only', () => {
    const supabase = fakeSupabase()
    createPrayerChannel({ supabase, groupId: 'g7', onRow() {} })
    const ch = supabase.channels[0]
    expect(ch.handlers.every(h => h.filter.filter === 'group_id=eq.g7')).toBe(true)
    expect(ch.handlers.map(h => h.filter.event).sort()).toEqual(['INSERT', 'UPDATE'])
  })

  it('forwards UPDATE rows to onRow', () => {
    const supabase = fakeSupabase()
    const onRow = vi.fn()
    createPrayerChannel({ supabase, groupId: 'g1', onRow })
    emit(supabase.channels[0], 'UPDATE', { id: 's1', prayer_order: [STEVE] })
    expect(onRow).toHaveBeenCalledWith({ id: 's1', prayer_order: [STEVE] })
  })

  it('treats a new dinner row as "reload everything", not a patch', () => {
    // A 4am rollover or another device opening tonight's table first
    // means the verse content may be stale too, so patching the row in
    // would leave the screen showing yesterday's dinner.
    const supabase = fakeSupabase()
    const onRow = vi.fn()
    const onNeedsResync = vi.fn()
    createPrayerChannel({ supabase, groupId: 'g1', onRow, onNeedsResync })
    emit(supabase.channels[0], 'INSERT', { id: 's2' })
    expect(onRow).not.toHaveBeenCalled()
    expect(onNeedsResync).toHaveBeenCalledWith('insert')
  })

  it.each(['CHANNEL_ERROR', 'TIMED_OUT', 'CLOSED'])(
    'asks for a resync when the channel reports %s',
    status => {
      // The old .subscribe() took no status callback at all, so a dead
      // channel was indistinguishable from a healthy quiet one.
      const supabase = fakeSupabase()
      const onNeedsResync = vi.fn()
      createPrayerChannel({ supabase, groupId: 'g1', onRow() {}, onNeedsResync })
      supabase.channels[0].statusCallback(status)
      expect(onNeedsResync).toHaveBeenCalledWith(status)
    }
  )

  it('does not ask for a resync while the channel is healthy', () => {
    const supabase = fakeSupabase()
    const onNeedsResync = vi.fn()
    createPrayerChannel({ supabase, groupId: 'g1', onRow() {}, onNeedsResync })
    supabase.channels[0].statusCallback('SUBSCRIBED')
    expect(onNeedsResync).not.toHaveBeenCalled()
  })

  it('goes silent after unsubscribe, so a late event cannot revive a torn-down screen', () => {
    const supabase = fakeSupabase()
    const onRow = vi.fn()
    const onNeedsResync = vi.fn()
    const sub = createPrayerChannel({ supabase, groupId: 'g1', onRow, onNeedsResync })

    sub.unsubscribe()
    emit(supabase.channels[0], 'UPDATE', { id: 's1' })
    supabase.channels[0].statusCallback('CHANNEL_ERROR')

    expect(supabase.removed).toEqual([sub.topic])
    expect(onRow).not.toHaveBeenCalled()
    expect(onNeedsResync).not.toHaveBeenCalled()
  })
})

describe('resolvePrayerLeader', () => {
  it('returns the first member who is neither absent nor has passed', () => {
    expect(resolvePrayerLeader([STEVE, KENDYL, MANDY], [], [])).toBe(STEVE)
    expect(resolvePrayerLeader([STEVE, KENDYL, MANDY], [STEVE], [])).toBe(KENDYL)
    expect(resolvePrayerLeader([STEVE, KENDYL, MANDY], [], [STEVE])).toBe(KENDYL)
  })

  it('skips several absent or passed members in a row', () => {
    expect(resolvePrayerLeader([STEVE, KENDYL, MANDY], [STEVE], [KENDYL])).toBe(MANDY)
    expect(resolvePrayerLeader([STEVE, KENDYL, MANDY], [STEVE, KENDYL], [])).toBe(MANDY)
  })

  it('returns null when nobody is eligible, and for an empty roster', () => {
    expect(resolvePrayerLeader([STEVE, KENDYL], [STEVE], [KENDYL])).toBeNull()
    expect(resolvePrayerLeader([STEVE, KENDYL], [], [STEVE, KENDYL])).toBeNull()
    expect(resolvePrayerLeader([], [], [])).toBeNull()
  })

  it('tolerates missing arrays rather than throwing on a partial payload', () => {
    expect(resolvePrayerLeader([STEVE, KENDYL], undefined, undefined)).toBe(STEVE)
    expect(resolvePrayerLeader(undefined, [], [])).toBeNull()
  })
})

describe('prayerStateFromRow', () => {
  it('offers the eligible leader while nobody has led', () => {
    const s = prayerStateFromRow({
      id: 's1', prayer_order: [STEVE, KENDYL, MANDY],
      absent_members: [STEVE], passed_members: [], prayer_leader_id: null
    })
    expect(s.currentPrayerId).toBe(KENDYL)
    expect(s.prayerComplete).toBe(false)
    expect(s.prayerLeaderId).toBeNull()
  })

  it('offers NO turn at all once somebody has led', () => {
    // The single most important behaviour of the correction.
    const s = prayerStateFromRow({
      id: 's1', prayer_order: [STEVE, KENDYL, MANDY],
      absent_members: [], passed_members: [], prayer_leader_id: STEVE
    })
    expect(s.prayerComplete).toBe(true)
    expect(s.currentPrayerId).toBeNull()
    expect(s.prayerLeaderId).toBe(STEVE)
  })

  it('distinguishes "nobody eligible" from "somebody led"', () => {
    const nobodyHere = prayerStateFromRow({
      id: 's1', prayer_order: [STEVE, KENDYL],
      absent_members: [STEVE, KENDYL], passed_members: [], prayer_leader_id: null
    })
    expect(nobodyHere.currentPrayerId).toBeNull()
    expect(nobodyHere.prayerComplete).toBe(false)
  })

  it('carries the previous next-leader through, since the row cannot know it', () => {
    // next_leader_id lives on the groups table, not group_verse, so a
    // Realtime payload can never supply it. Keeping the last known
    // value is better than blanking "Kendyl is up next time".
    const s = prayerStateFromRow({
      id: 's1', prayer_order: [STEVE], absent_members: [],
      passed_members: [], prayer_leader_id: STEVE
    }, KENDYL)
    expect(s.nextLeaderId).toBe(KENDYL)
    expect(prayerStateFromRow({ id: 's1', prayer_order: [STEVE] }).nextLeaderId).toBeNull()
  })

  it('returns null for a missing row', () => {
    expect(prayerStateFromRow(null)).toBeNull()
  })
})

describe('memberPrayerState', () => {
  const state = {
    prayerLeaderId: STEVE,
    passedMembers: [KENDYL],
    absentMembers: [MANDY, STEVE]
  }

  it('classifies each of the four states', () => {
    expect(memberPrayerState(STEVE, state)).toBe(PRAYER_STATE.LED)    // led beats absent
    expect(memberPrayerState(KENDYL, state)).toBe(PRAYER_STATE.PASSED)
    expect(memberPrayerState(MANDY, state)).toBe(PRAYER_STATE.ABSENT)
    expect(memberPrayerState('other', state)).toBe(PRAYER_STATE.PENDING)
  })

  it('does not throw on a missing state, and does not treat null as the leader', () => {
    expect(memberPrayerState(STEVE, null)).toBe(PRAYER_STATE.PENDING)
    expect(memberPrayerState(null, { prayerLeaderId: null })).toBe(PRAYER_STATE.PENDING)
  })
})

describe('normalizePrayerState', () => {
  it('fills in every field from a partial row without inventing membership', () => {
    const s = normalizePrayerState({ session_id: 's1', prayer_order: [STEVE] })
    expect(s.prayerOrder).toEqual([STEVE])
    expect(s.passedMembers).toEqual([])
    expect(s.absentMembers).toEqual([])
    expect(s.prayerLeaderId).toBeNull()
    expect(s.prayerComplete).toBe(false)
    expect(s.sessionExists).toBe(true)
  })

  it('respects an explicit session_exists = false', () => {
    expect(normalizePrayerState({ session_exists: false }).sessionExists).toBe(false)
  })

  it('returns null for nothing', () => {
    expect(normalizePrayerState(undefined)).toBeNull()
  })
})

describe('describeOutcome', () => {
  const nameFor = id => ({ [STEVE]: 'Steve', [KENDYL]: 'Kendyl' }[id] || 'Someone')

  it('names the next DINNER\'s leader after a recorded prayer', () => {
    expect(describeOutcome({
      outcome: OUTCOME.RECORDED,
      state: { prayerComplete: true, prayerLeaderId: STEVE, nextLeaderId: KENDYL },
      memberId: STEVE, action: 'pray'
    }, nameFor)).toBe('Steve led prayer tonight. Kendyl is up next time. 🙏')
  })

  it('does not tell a solo member they are up next after themselves', () => {
    expect(describeOutcome({
      outcome: OUTCOME.RECORDED,
      state: { prayerComplete: true, prayerLeaderId: STEVE, nextLeaderId: STEVE },
      memberId: STEVE, action: 'pray'
    }, nameFor)).toBe('Steve led prayer tonight. 🙏')
  })

  it('never claims a prayer for a refused mutation', () => {
    const msg = describeOutcome({
      outcome: OUTCOME.REFUSED,
      state: { prayerComplete: false, currentPrayerId: KENDYL },
      memberId: STEVE, action: 'pray'
    }, nameFor)
    expect(msg).not.toMatch(/Steve led/)
    expect(msg).toBe('The table has already moved on — Kendyl is leading tonight.')
  })

  it('names whoever actually led when a refusal is because prayer already happened', () => {
    expect(describeOutcome({
      outcome: OUTCOME.REFUSED,
      state: { prayerComplete: true, prayerLeaderId: KENDYL, currentPrayerId: null },
      memberId: STEVE, action: 'pray'
    }, nameFor)).toBe('Kendyl already led prayer tonight. 🙏')
  })

  it('hands the offer onward after a pass, without completing the dinner', () => {
    expect(describeOutcome({
      outcome: OUTCOME.RECORDED,
      state: { prayerComplete: false, currentPrayerId: KENDYL },
      memberId: STEVE, action: 'pass'
    }, nameFor)).toBe("Steve passed tonight — Kendyl can lead if they'd like. 🙏")
  })

  it('says the passer leads again next time when nobody else is eligible', () => {
    expect(describeOutcome({
      outcome: OUTCOME.RECORDED,
      state: { prayerComplete: false, currentPrayerId: null },
      memberId: STEVE, action: 'pass'
    }, nameFor)).toBe('Steve passed tonight. Steve leads again next time.')
  })

  it('reports a transport failure as a retryable save problem', () => {
    expect(describeOutcome({
      outcome: OUTCOME.FAILED, state: null, memberId: STEVE, action: 'pray'
    }, nameFor)).toBe("That didn't save. Tap it again when you're ready.")
  })
})

describe('createPrayerCoordinator argument handling', () => {
  it('refuses to be built without an rpc function', () => {
    expect(() => createPrayerCoordinator({ groupId: 'g1' })).toThrow(/rpc function/)
  })

  it('passes group_id_input on every call', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: [{ session_exists: true }], error: null })
    const c = createPrayerCoordinator({ rpc, groupId: 'g9' })
    await c.resync()
    expect(rpc).toHaveBeenCalledWith('get_prayer_session_state', { group_id_input: 'g9' })
  })

  it('calls record_prayer_leader with the expected leader', async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: [{ prayer_leader_id: STEVE, recorded: true }], error: null
    })
    const c = createPrayerCoordinator({ rpc, groupId: 'g9' })
    const res = await c.recordPrayer(STEVE)
    expect(rpc).toHaveBeenCalledWith('record_prayer_leader',
      { group_id_input: 'g9', expected_leader_id: STEVE })
    expect(res.outcome).toBe(OUTCOME.RECORDED)
  })

  it('surfaces an rpc error from loadSession rather than rendering an empty table', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: null, error: new Error('boom') })
    const c = createPrayerCoordinator({ rpc, groupId: 'g9' })
    await expect(c.loadSession()).rejects.toThrow('boom')
  })
})
