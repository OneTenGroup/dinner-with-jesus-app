import { describe, it, expect, beforeEach } from 'vitest'
import lib from '../src/data/library.json'
import { tonightsDinner, dayNumber, searchDinners, categories, slug } from '../src/lib/library.js'

// Minimal localStorage for the node test environment.
function installStorage() {
  const m = new Map()
  globalThis.localStorage = {
    getItem: k => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: k => m.delete(k)
  }
}

describe('public library bundle', () => {
  it('contains all 354 published dinners with complete content', () => {
    expect(lib).toHaveLength(354)
    for (const d of lib) {
      expect(d.id).toMatch(/^[0-9a-f-]{36}$/)
      expect(d.r && d.c && d.v && d.x && d.p).toBeTruthy()
      expect(d.q.length).toBeGreaterThanOrEqual(1)
    }
    expect(new Set(lib.map(d => d.id)).size).toBe(354)
  })
  it('matches the canonical editorial file word for word (no rewriting)', async () => {
    const canon = (await import('../data/dwj_354_canonical_library.json', { with: { type: 'json' } })).default.dinners
    const byId = new Map(canon.map(d => [d.id, d]))
    for (const d of lib) {
      const c = byId.get(d.id)
      expect(c, d.id).toBeTruthy()
      expect([d.r, d.c, d.v, d.x, d.p]).toEqual([c.verse_ref, c.category, c.verse_text, c.context_text, c.prayer_level_1])
      expect(d.q).toEqual([c.question_level_1, c.question_level_2, c.question_level_3].filter(Boolean))
    }
  })
  it('exposes no private or administrative fields', () => {
    expect(Object.keys(lib[0]).sort()).toEqual(['c', 'id', 'p', 'q', 'r', 'v', 'x'])
  })
})

describe('tonight\'s dinner', () => {
  it('is the same for everyone on a date and changes the next day', () => {
    const a = tonightsDinner(lib, new Date(2026, 11, 24, 3))
    const b = tonightsDinner(lib, new Date(2026, 11, 24, 23))
    const c = tonightsDinner(lib, new Date(2026, 11, 25, 3))
    expect(a.id).toBe(b.id)
    expect(c.id).not.toBe(a.id)
  })
  it('walks the whole library before repeating', () => {
    const seen = new Set()
    for (let i = 0; i < lib.length; i++) seen.add(tonightsDinner(lib, new Date(2027, 0, 1 + i)).id)
    expect(seen.size).toBe(lib.length)
  })
  it('handles an empty list', () => expect(tonightsDinner([])).toBeNull())
  it('dayNumber is local-calendar based', () => {
    expect(dayNumber(new Date(2026, 11, 25)) - dayNumber(new Date(2026, 11, 24))).toBe(1)
  })
})

describe('search and topics', () => {
  it('lists every topic with counts summing to the library', () => {
    const cats = categories(lib)
    expect(cats.reduce((n, c) => n + c.count, 0)).toBe(354)
    expect(cats.length).toBeGreaterThan(20)
  })
  it('filters by topic', () => {
    expect(searchDinners(lib, '', 'Grief & Loss').every(d => d.c === 'Grief & Loss')).toBe(true)
  })
  it('finds by reference and by words, all terms required', () => {
    expect(searchDinners(lib, 'psalm 23').some(d => d.r.startsWith('Psalm 23'))).toBe(true)
    expect(searchDinners(lib, 'zzzqqq')).toHaveLength(0)
    expect(searchDinners(lib, 'forgive', 'Forgiveness').length).toBeGreaterThan(0)
  })
  it('topic slugs are safe analytics codes', () => {
    for (const c of categories(lib)) expect(slug(c.name)).toMatch(/^[a-z0-9_]{1,40}$/)
    expect(slug('Grief & Loss')).toBe('grief_and_loss')
  })
})

describe('guest store (local only)', () => {
  let g
  beforeEach(async () => { installStorage(); g = await import('../src/lib/guestStore.js') })

  it('stores favorites and progress as ids only', () => {
    expect(g.toggleFavorite('a')).toBe(true)
    g.markCompleted('a', new Date('2026-12-24T00:00:00Z'))
    const raw = localStorage.getItem('dwj_guest_v1')
    expect(JSON.parse(raw)).toMatchObject({ favorites: ['a'], completed: { a: '2026-12-24T00:00:00.000Z' } })
    expect(g.toggleFavorite('a')).toBe(false)
  })
  it('counts a returning guest only on a later day', () => {
    expect(g.noteVisit(new Date('2026-12-24T10:00:00Z')).returning).toBe(false)
    expect(g.noteVisit(new Date('2026-12-24T20:00:00Z')).returning).toBe(false)
    expect(g.noteVisit(new Date('2026-12-25T10:00:00Z')).returning).toBe(true)
  })
  it('merge on sign-in is a set union: no duplicates, nothing lost', () => {
    g.toggleFavorite('a'); g.toggleFavorite('b'); g.markCompleted('a')
    const merged = g.mergeFromServer({ favorites: ['b', 'c'], completed: ['a', 'z'] })
    expect(merged.favorites.sort()).toEqual(['a', 'b', 'c'])
    expect(merged.completed.sort()).toEqual(['a', 'z'])
    const again = g.mergeFromServer({ favorites: ['b', 'c'], completed: ['a', 'z'] })
    expect(again).toEqual(merged)
  })
  it('survives corrupt storage and unavailable storage', () => {
    localStorage.setItem('dwj_guest_v1', '{not json')
    expect(g.readGuest().favorites).toEqual([])
    globalThis.localStorage = { getItem() { throw new Error('blocked') }, setItem() { throw new Error('blocked') } }
    expect(() => g.toggleFavorite('x')).not.toThrow()
  })
})
