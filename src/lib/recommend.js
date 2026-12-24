import { dayNumber } from './library'

// "For you" suggestions. Computed entirely on the device from the
// dinner ids this person has read or saved -- no profile data, no server
// call, nothing sent anywhere. Accounts get the same behaviour because their
// synced ids are merged into the same local store.
//
// Shape: lean toward topics the person keeps returning to, never repeat a
// dinner they've already read, cap each topic so the list stays varied, and
// always include one dinner from a topic they haven't tried. Deterministic per
// day, so the list is stable while they browse and refreshes tomorrow.

const FAVORITE_WEIGHT = 2
const READ_WEIGHT = 1
const MAX_PER_TOPIC = 2

function hash(str) {
  let h = 2166136261
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619) }
  h ^= h >>> 16; h = Math.imul(h, 2246822507); h ^= h >>> 13; h = Math.imul(h, 3266489909); h ^= h >>> 16
  return (h >>> 0) / 4294967295
}

export function topicAffinity(list, state) {
  const byId = new Map(list.map(d => [d.id, d]))
  const weight = {}
  for (const id of state.favorites || []) {
    const d = byId.get(id); if (d) weight[d.c] = (weight[d.c] || 0) + FAVORITE_WEIGHT
  }
  for (const id of Object.keys(state.completed || {})) {
    const d = byId.get(id); if (d) weight[d.c] = (weight[d.c] || 0) + READ_WEIGHT
  }
  return weight
}

export function recommend(list, state, { date = new Date(), limit = 5, exclude = [] } = {}) {
  const weight = topicAffinity(list, state)
  if (!Object.keys(weight).length) return []

  const done = new Set([...Object.keys(state.completed || {}), ...exclude])
  const day = dayNumber(date)
  const jitter = d => hash(day + ':' + d.id) * 0.5 // keeps ties and near-ties from always resolving the same way

  const candidates = list
    .filter(d => !done.has(d.id))
    .map(d => ({ d, score: (weight[d.c] || 0) + jitter(d) }))
    .sort((a, b) => b.score - a.score)

  const picked = []
  const perTopic = {}
  for (const { d } of candidates) {
    if (picked.length >= limit - 1) break
    if ((weight[d.c] || 0) === 0) continue
    if ((perTopic[d.c] || 0) >= MAX_PER_TOPIC) continue
    perTopic[d.c] = (perTopic[d.c] || 0) + 1
    picked.push(d)
  }

  // One discovery from a topic they haven't touched.
  const fresh = candidates.map(c => c.d).filter(d => !weight[d.c] && !picked.includes(d))
    .sort((a, b) => hash(day + 'x' + a.id) - hash(day + 'x' + b.id))[0]
  if (fresh) picked.push(fresh)

  // Backfill if their favorite topics are nearly exhausted.
  for (const { d } of candidates) {
    if (picked.length >= limit) break
    if (!picked.includes(d)) picked.push(d)
  }
  return picked.slice(0, limit)
}
