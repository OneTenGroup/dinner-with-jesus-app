// Public devotional library. All published dinners are bundled (see
// scripts/build-public-library.mjs) and loaded on demand, so guests never
// need an account, a network round trip, or a database policy to read them.
// Pure helpers below are unit tested.

let cache = null

export async function loadLibrary() {
  if (!cache) cache = (await import('../data/library.json')).default
  return cache
}

// Days since epoch for a LOCAL calendar date, so "tonight" flips at the
// guest's own midnight, not UTC's.
export function dayNumber(date = new Date()) {
  return Math.floor(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000)
}

// Everyone on the same date gets the same dinner. Ids are random UUIDs, so
// sorting by id is a stable pseudo-shuffle -- no repeats until the whole
// library has been walked.
export function tonightsDinner(list, date = new Date()) {
  if (!list.length) return null
  const ordered = [...list].sort((a, b) => (a.id < b.id ? -1 : 1))
  return ordered[dayNumber(date) % ordered.length]
}

export function slug(category) {
  return String(category || '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40)
}

export function categories(list) {
  const counts = new Map()
  for (const d of list) counts.set(d.c, (counts.get(d.c) || 0) + 1)
  return [...counts.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => a.name.localeCompare(b.name))
}

export function searchDinners(list, query = '', category = '') {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean)
  return list.filter(d => {
    if (category && d.c !== category) return false
    if (!terms.length) return true
    const hay = `${d.r} ${d.c} ${d.v} ${d.x} ${d.q.join(' ')}`.toLowerCase()
    return terms.every(t => hay.includes(t))
  })
}
