// The client side of the prayer-leader rotation.
//
// THE FEATURE: Dinner with Jesus remembers who leads prayer, so the
// family never has to. Exactly one person normally leads per dinner.
// The rotation that matters runs ACROSS dinners:
//
//     Tue Steve -> Wed Kendyl -> Thu Mandy -> Fri Avery -> Sat Steve
//
// Within one dinner there is a single leader, not a queue. That is the
// correction made on 2026-09-15: the previous version rotated every
// member through a turn inside one dinner, which was the wrong product.
//
// Supabase is the only authority. The three reliability rules below
// survived that correction unchanged, because they were the part that
// worked:
//
// 1. NEVER ANNOUNCE AN UNCONFIRMED TRANSITION. record_prayer_leader()
//    returns normally when its CAS guard REFUSES the write, so "no
//    exception" is not evidence of success. Every mutation here is
//    followed by an authoritative re-read and an explicit check before
//    any success is reported.
//
// 2. REALTIME IS AN OPTIMISATION, NOT AUTHORITY. A postgres_changes
//    payload carries the raw row only, so it is interpreted with the
//    same rules the server uses. When the channel errors, times out or
//    closes -- or the phone simply locks during dinner -- correctness
//    comes from a resync read, not from the channel recovering.
//
// 3. ONE STABLE SUBSCRIPTION PER DINNER. Each subscription instance
//    gets its own topic, so tearing one down can never race a new one
//    onto the same topic and silently deafen the device.

export const PRAYER_STATE = {
  // Actually led tonight's prayer. At most one member per dinner.
  LED: 'led',
  // Present, but would rather not lead tonight. Keeps their turn.
  PASSED: 'passed',
  // Not at dinner tonight. Their turn is skipped.
  ABSENT: 'absent',
  // Still eligible to lead tonight.
  PENDING: 'pending'
}

export const OUTCOME = {
  // The mutation wrote what we asked it to.
  RECORDED: 'recorded',
  // Already true before we asked: a double tap, or a retry after a
  // lost response. Benign -- the table is in the state the user wanted.
  ALREADY: 'already_recorded',
  // The server refused: our view was stale, or prayer already happened.
  // NEVER report success for this.
  REFUSED: 'refused',
  // The call itself failed. Nothing is known to have changed.
  FAILED: 'failed'
}

const EMPTY = Object.freeze([])

function arr(v) {
  return Array.isArray(v) ? v : EMPTY
}

// Member ids are uuids. Realtime payloads and RPC responses have been
// observed to differ in case, and an id that differs only by case is
// the same person -- a raw string compare would strand a dinner on
// somebody who has already led.
//
// Absence of an id is never a match. Two nulls are not "the same
// person": treating them as equal would report a member as having led
// on a dinner where nobody has, and would let a confirmation step pass
// on a null expected leader.
function sameId(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false
  return a.toLowerCase() === b.toLowerCase()
}

function includesId(list, id) {
  return arr(list).some(x => sameId(x, id))
}

/**
 * Tonight's ELIGIBLE leader: the first member of tonight's order who is
 * neither absent nor has passed. Mirrors public.resolve_prayer_leader().
 *
 * Says nothing about whether prayer already happened -- that is
 * prayerLeaderId. Only needed for interpreting a raw Realtime row,
 * since every RPC returns the server's own resolved values.
 */
export function resolvePrayerLeader(prayerOrder, absentMembers, passedMembers) {
  for (const id of arr(prayerOrder)) {
    if (!includesId(absentMembers, id) && !includesId(passedMembers, id)) return id
  }
  return null
}

/**
 * Which of the four states a member is in tonight. Precedence is
 * LED > PASSED > ABSENT > PENDING, matching the migration: having led
 * is a permanent fact about tonight, so somebody who led and then left
 * the table still reads as having led.
 */
export function memberPrayerState(memberId, state) {
  if (state && sameId(state.prayerLeaderId, memberId)) return PRAYER_STATE.LED
  if (includesId(state?.passedMembers, memberId)) return PRAYER_STATE.PASSED
  if (includesId(state?.absentMembers, memberId)) return PRAYER_STATE.ABSENT
  return PRAYER_STATE.PENDING
}

/**
 * Normalise any prayer-bearing RPC row into one canonical shape. All of
 * get_or_create_tonight_session / get_prayer_session_state /
 * record_prayer_leader / pass_prayer_turn / set_member_passed /
 * set_member_absent return these same prayer columns.
 */
export function normalizePrayerState(row) {
  if (!row) return null
  return {
    sessionId: row.session_id ?? null,
    prayerOrder: arr(row.prayer_order),
    absentMembers: arr(row.absent_members),
    passedMembers: arr(row.passed_members),
    // Who actually led tonight, or null if nobody has yet.
    prayerLeaderId: row.prayer_leader_id ?? null,
    // Tonight's eligible leader; null once anybody has led.
    currentPrayerId: row.current_prayer_id ?? null,
    // The NEXT DINNER's leader -- never a second turn tonight.
    nextLeaderId: row.next_leader_id ?? null,
    prayerComplete: !!row.prayer_complete,
    // get_prayer_session_state() is the only one that reports this; the
    // others are only called when a session already exists.
    sessionExists: row.session_exists === undefined ? true : !!row.session_exists
  }
}

/**
 * Interpret a raw group_verse row from a Realtime postgres_changes
 * payload, which has no server-computed fields.
 *
 * nextLeaderId cannot be derived from this row -- it lives on the
 * groups table -- so it is left null and the caller keeps whatever it
 * already had. It only matters once prayer is complete, and the
 * authoritative resync supplies it.
 */
export function prayerStateFromRow(row, previousNextLeaderId = null) {
  if (!row) return null
  const order = arr(row.prayer_order)
  const absent = arr(row.absent_members)
  const passed = arr(row.passed_members)
  const leader = row.prayer_leader_id ?? null

  return {
    sessionId: row.id ?? null,
    prayerOrder: order,
    absentMembers: absent,
    passedMembers: passed,
    prayerLeaderId: leader,
    // Once somebody has led, tonight offers no further turn -- exactly
    // as derive_prayer_state() does server-side.
    currentPrayerId: leader ? null : resolvePrayerLeader(order, absent, passed),
    nextLeaderId: previousNextLeaderId,
    prayerComplete: leader !== null,
    sessionExists: true
  }
}

/**
 * Coordinates every prayer mutation as: mutate -> authoritative
 * re-read -> confirm the transition -> only then report an outcome.
 *
 * `rpc(name, args)` must resolve to Supabase's `{ data, error }`.
 */
export function createPrayerCoordinator({ rpc, groupId }) {
  if (typeof rpc !== 'function') throw new Error('createPrayerCoordinator needs an rpc function')

  // What THIS device last brought about. Needed because "the state we
  // wanted is true" is not on its own proof that this call achieved
  // anything: after somebody legitimately leads, a STALE device tapping
  // for that same person would also find them recorded as leader and
  // would wrongly be told it had just recorded their prayer. Only a
  // duplicate of an action this device itself achieved is benign.
  let lastAchieved = null

  function matchesLastAchieved(memberId, action) {
    return !!lastAchieved &&
      sameId(lastAchieved.memberId, memberId) &&
      lastAchieved.action === action
  }

  async function call(name, args) {
    const { data, error } = await rpc(name, { group_id_input: groupId, ...args })
    if (error) throw error
    const row = Array.isArray(data) ? data[0] : data
    if (!row) throw new Error(`${name} returned no row`)
    return row
  }

  /** Read-only authoritative state. Creates nothing. */
  async function resync() {
    return normalizePrayerState(await call('get_prayer_session_state', {}))
  }

  /**
   * Runs a mutation, then ALWAYS re-reads authoritative state and
   * confirms the transition before deciding what happened. `recorded`
   * from the RPC distinguishes RECORDED from ALREADY -- it is never
   * used to decide success on its own.
   */
  async function mutate({ name, args, memberId, action, confirm }) {
    let mutationRow
    try {
      mutationRow = await call(name, args)
    } catch (err) {
      // The write may or may not have landed -- a dropped response is
      // indistinguishable from a failure here. Resync so the UI is at
      // least truthful, and report FAILED rather than guessing.
      let state = null
      try { state = await resync() } catch { /* offline; keep last known state */ }
      // If what we were aiming for is now true, this device probably
      // did cause it and lost the reply. Remember it, so the user's
      // natural next move -- tap again -- reads as their own duplicate
      // rather than as somebody else beating them to it.
      if (state && confirm(state)) lastAchieved = { memberId, action }
      return { outcome: OUTCOME.FAILED, state, memberId, action, error: err }
    }

    // Step 2: authoritative re-read. Deliberately a separate call --
    // the mutation's own return value is not treated as proof.
    let state
    try {
      state = await resync()
    } catch {
      // Resync failed; fall back to the mutation's own server-computed
      // row, without upgrading the outcome beyond what it can prove.
      state = normalizePrayerState(mutationRow)
    }

    // Step 3: confirm.
    if (!confirm(state)) {
      return { outcome: OUTCOME.REFUSED, state, memberId, action }
    }

    if (mutationRow.recorded) {
      lastAchieved = { memberId, action }
      return { outcome: OUTCOME.RECORDED, state, memberId, action }
    }

    // The server wrote nothing. Benign only if this device already
    // achieved this exact transition itself.
    return {
      outcome: matchesLastAchieved(memberId, action) ? OUTCOME.ALREADY : OUTCOME.REFUSED,
      state,
      memberId,
      action
    }
  }

  return {
    /**
     * get_or_create_tonight_session(): the one call allowed to create
     * tonight's dinner. Returns the dinner content and the state.
     */
    async loadSession() {
      const row = await call('get_or_create_tonight_session', {})
      return {
        state: normalizePrayerState(row),
        wasCreated: !!row.was_created,
        verse: {
          id: row.dinner_verse_id,
          verse_ref: row.verse_ref,
          category: row.category,
          verse_text: row.verse_text,
          context_text: row.context_text,
          question_level_1: row.question_level_1,
          question_level_2: row.question_level_2,
          question_level_3: row.question_level_3,
          prayer_level_1: row.prayer_text
        },
        verseDate: row.verse_date
      }
    },

    resync,

    /**
     * "We prayed together" -- records whoever the caller believes is
     * leading as tonight's leader. This is what completes the dinner
     * and advances the cross-dinner rotation.
     */
    recordPrayer(expectedLeaderId) {
      return mutate({
        name: 'record_prayer_leader',
        args: { expected_leader_id: expectedLeaderId },
        memberId: expectedLeaderId,
        action: 'pray',
        confirm: state => sameId(state?.prayerLeaderId, expectedLeaderId)
      })
    },

    /**
     * "Would rather pass tonight" -- present, but not leading. Keeps
     * their place in the rotation for the next dinner.
     */
    passTurn(expectedLeaderId) {
      return mutate({
        name: 'pass_prayer_turn',
        args: { expected_leader_id: expectedLeaderId },
        memberId: expectedLeaderId,
        action: 'pass',
        confirm: state => includesId(state?.passedMembers, expectedLeaderId)
      })
    },

    /** "Not here tonight" / back at the table. */
    setAbsent(memberId, absent) {
      return mutate({
        name: 'set_member_absent',
        args: { member_id_input: memberId, absent },
        memberId,
        action: absent ? 'absent' : 'present',
        confirm: state => includesId(state?.absentMembers, memberId) === absent
      })
    },

    /** Put somebody who passed back into tonight's reckoning. */
    restorePassed(memberId) {
      return mutate({
        name: 'set_member_passed',
        args: { member_id_input: memberId, passed: false },
        memberId,
        action: 'unpass',
        confirm: state => !includesId(state?.passedMembers, memberId)
      })
    },

    applyRealtimeRow: prayerStateFromRow
  }
}

/**
 * Human-readable result of a prayer mutation. Kept beside the
 * coordinator so the "never claim an unconfirmed prayer" rule and the
 * wording that depends on it cannot drift apart.
 */
export function describeOutcome({ outcome, state, memberId, action }, nameFor) {
  const who = nameFor(memberId)

  if (outcome === OUTCOME.FAILED) {
    return "That didn't save. Tap it again when you're ready."
  }

  if (outcome === OUTCOME.REFUSED) {
    // The defining case: say nothing that implies this tap did anything.
    if (state?.prayerComplete) {
      return `${nameFor(state.prayerLeaderId)} already led prayer tonight. 🙏`
    }
    if (state?.currentPrayerId) {
      return `The table has already moved on — ${nameFor(state.currentPrayerId)} is leading tonight.`
    }
    return 'The table has already moved on.'
  }

  if (action === 'pass') {
    // A pass never completes the dinner; it hands the offer onward.
    if (state?.currentPrayerId) {
      return `${who} passed tonight — ${nameFor(state.currentPrayerId)} can lead if they'd like. 🙏`
    }
    return `${who} passed tonight. ${who} leads again next time.`
  }

  // A recorded prayer completes the dinner, and the only "next" worth
  // naming is the next DINNER's leader.
  if (state?.prayerComplete) {
    return state.nextLeaderId && !sameId(state.nextLeaderId, memberId)
      ? `${who} led prayer tonight. ${nameFor(state.nextLeaderId)} is up next time. 🙏`
      : `${who} led prayer tonight. 🙏`
  }

  return `${who} led prayer tonight. 🙏`
}

let channelSeq = 0

/**
 * One stable Realtime subscription per dinner, with failure reported
 * instead of swallowed.
 *
 * The topic includes a per-instance nonce so tearing one subscription
 * down and standing another up can never collide on the same topic --
 * the race that could leave .subscribe() reporting SUBSCRIBED on a
 * channel the server had already torn down.
 *
 * `onNeedsResync(reason)` fires whenever the channel cannot be trusted.
 * It is the caller's job to do an authoritative read; this module never
 * polls.
 */
export function createPrayerChannel({ supabase, groupId, onRow, onNeedsResync }) {
  const topic = `prayer:${groupId}:${++channelSeq}`
  let closed = false

  const channel = supabase
    .channel(topic)
    .on(
      'postgres_changes',
      { event: 'UPDATE', schema: 'public', table: 'group_verse', filter: `group_id=eq.${groupId}` },
      payload => { if (!closed) onRow?.(payload?.new) }
    )
    .on(
      'postgres_changes',
      { event: 'INSERT', schema: 'public', table: 'group_verse', filter: `group_id=eq.${groupId}` },
      // A new dinner row appearing (the 4am rollover, or another device
      // opening tonight's table first) means this screen's whole
      // session may be stale -- content included -- so ask for a full
      // reload rather than patching the row in.
      () => { if (!closed) onNeedsResync?.('insert') }
    )
    .subscribe(status => {
      if (closed) return
      // Without a status callback a dead channel is indistinguishable
      // from a healthy quiet one.
      if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        onNeedsResync?.(status)
      }
    })

  return {
    topic,
    unsubscribe() {
      closed = true
      supabase.removeChannel(channel)
    }
  }
}
