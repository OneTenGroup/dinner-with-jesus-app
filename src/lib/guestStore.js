// Guest preferences, favorites and progress live ONLY on this device
// (localStorage). Nothing here is sent anywhere unless the person later
// creates an account and signs in, at which point favorites/progress are
// merged into their account by dinner id (see mergeFromServer) -- a set
// union, so signing in on several devices never creates duplicates.
//
// Stores dinner ids and timestamps only. Never prayer, journal or
// conversation content.

const KEY = 'dwj_guest_v1'

function blank() {
  return { favorites: [], completed: {}, visits: 0, lastVisit: null }
}

export function readGuest() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || 'null')
    if (!raw || typeof raw !== 'object') return blank()
    return {
      favorites: Array.isArray(raw.favorites) ? raw.favorites.filter(x => typeof x === 'string') : [],
      completed: raw.completed && typeof raw.completed === 'object' ? raw.completed : {},
      visits: Number(raw.visits) || 0,
      lastVisit: raw.lastVisit || null
    }
  } catch {
    return blank()
  }
}

function write(state) {
  try { localStorage.setItem(KEY, JSON.stringify(state)) } catch { /* private mode / full: stay usable */ }
  return state
}

// Returns whether this device has been here before (for the anonymous
// "returning guest" counter), and records today's visit.
export function noteVisit(now = new Date()) {
  const s = readGuest()
  const today = now.toISOString().slice(0, 10)
  const returning = s.visits > 0 && s.lastVisit !== today
  if (s.lastVisit !== today) write({ ...s, visits: s.visits + 1, lastVisit: today })
  return { returning }
}

export function isFavorite(id) {
  return readGuest().favorites.includes(id)
}

export function toggleFavorite(id) {
  const s = readGuest()
  const favorites = s.favorites.includes(id) ? s.favorites.filter(x => x !== id) : [...s.favorites, id]
  write({ ...s, favorites })
  return favorites.includes(id)
}

export function markCompleted(id, now = new Date()) {
  const s = readGuest()
  write({ ...s, completed: { ...s.completed, [id]: s.completed[id] || now.toISOString() } })
}

export function isCompleted(id) {
  return !!readGuest().completed[id]
}

// Union by id, order-stable, no duplicates.
export function union(a = [], b = []) {
  return [...new Set([...a, ...b])]
}

// Called after sign-in with whatever the server already holds for this
// account. Local and server state are unioned; the result is saved locally
// and returned so the caller can push the same set back up.
export function mergeFromServer(server = {}) {
  const s = readGuest()
  const favorites = union(s.favorites, server.favorites || [])
  const completed = { ...s.completed }
  for (const id of server.completed || []) completed[id] = completed[id] || null
  write({ ...s, favorites, completed })
  return { favorites, completed: Object.keys(completed) }
}
