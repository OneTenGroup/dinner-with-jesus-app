import { useState, useEffect, useMemo } from 'react'
import { loadLibrary, searchDinners, categories } from '../lib/library'
import { recommend } from '../lib/recommend'
import { funnel } from '../lib/funnel'
import { readGuest } from '../lib/guestStore'
import { Page, DinnerView, T, card, label, body, button, ghost, navigate } from './public/ui'

// "Explore All Devotionals" -- every published dinner, searchable and
// filterable by topic, with no account. /explore/<dinner id> opens one.
export default function ExplorePage() {
  const [list, setList] = useState(null)
  const [failed, setFailed] = useState(false)
  const [q, setQ] = useState('')
  const [cat, setCat] = useState('')
  const [onlySaved, setOnlySaved] = useState(false)
  const [, bump] = useState(0)

  const openId = (window.location.pathname.match(/^\/explore\/([0-9a-f-]{36})/) || [])[1]

  useEffect(() => {
    document.title = 'All Devotionals — Dinner with Jesus'
    funnel('explore_view', null, { once: true })
    loadLibrary().then(setList).catch(() => setFailed(true))
  }, [])
  useEffect(() => { const on = () => bump(n => n + 1); window.addEventListener('popstate', on); return () => window.removeEventListener('popstate', on) }, [])

  const guest = readGuest()
  const cats = useMemo(() => (list ? categories(list) : []), [list])
  const forYou = useMemo(() => (list ? recommend(list, guest, { limit: 4 }) : []), [list, guest.favorites.length, Object.keys(guest.completed).length])
  const shown = useMemo(() => {
    if (!list) return []
    const found = searchDinners(list, q, cat)
    return onlySaved ? found.filter(d => guest.favorites.includes(d.id)) : found
  }, [list, q, cat, onlySaved, guest.favorites.length])

  if (failed) {
    return <Page back={{ href: '/app', label: 'Home' }}><p style={body}>We couldn't load the devotionals. Please check your connection and try again.</p></Page>
  }
  if (!list) {
    return <Page back={{ href: '/app', label: 'Home' }}><p style={{ ...body, textAlign: 'center', color: T.muted }} role="status">Loading…</p></Page>
  }

  const open = openId && list.find(d => d.id === openId)
  if (open) {
    return (
      <Page back={{ href: '/explore', label: 'All devotionals' }}>
        <DinnerView
          key={open.id}
          dinner={open}
          heading={<h1 style={{ ...body, fontSize: 20, textAlign: 'center', margin: '0 0 4px' }}>{open.r}</h1>}
          onExplore={() => navigate('/explore')}
        />
      </Page>
    )
  }

  const input = { width: '100%', boxSizing: 'border-box', minHeight: 48, padding: '10px 14px', fontSize: 16, borderRadius: 10, border: T.border, background: T.card, color: T.cream, fontFamily: 'Georgia, serif' }

  return (
    <Page back={{ href: '/app', label: 'Home' }}>
      <h1 style={{ ...body, fontSize: 22, textAlign: 'center', margin: '0 0 4px' }}>All devotionals</h1>
      <p style={{ color: T.muted, fontSize: 13, textAlign: 'center', margin: '0 0 16px' }}>{list.length} dinners · Always free · No account needed</p>

      {forYou.length > 0 && !q && !cat && !onlySaved && (
        <section aria-labelledby="foryou-h" style={{ marginBottom: 18 }}>
          <div id="foryou-h" style={{ ...label, marginBottom: 8 }}>For you</div>
          {forYou.map(d => (
            <a key={d.id} href={`/explore/${d.id}`} onClick={(e) => { if (!(e.metaKey || e.ctrlKey)) { e.preventDefault(); navigate(`/explore/${d.id}`) } }}
              style={{ ...card, display: 'block', textDecoration: 'none', padding: '0.9rem 1.1rem', marginBottom: 8, borderColor: 'rgba(201,168,76,0.6)' }}>
              <div style={{ ...label, marginBottom: 2 }}>{d.c}</div>
              <div style={{ ...body, fontSize: 16, fontWeight: 600 }}>{d.r}</div>
            </a>
          ))}
          <p style={{ color: T.muted, fontSize: 12, margin: '4px 0 0' }}>Based only on what you've read and saved on this device.</p>
        </section>
      )}

      <label htmlFor="ex-search" style={{ ...label, display: 'block' }}>Search</label>
      <input id="ex-search" type="search" style={input} value={q} onChange={e => setQ(e.target.value)} placeholder="a verse, a word, a feeling…" autoComplete="off" />

      <label htmlFor="ex-topic" style={{ ...label, display: 'block', marginTop: 14 }}>Topic</label>
      <select id="ex-topic" style={input} value={cat} onChange={e => setCat(e.target.value)}>
        <option value="">All topics</option>
        {cats.map(c => <option key={c.name} value={c.name}>{c.name} ({c.count})</option>)}
      </select>

      {guest.favorites.length > 0 && (
        <label style={{ display: 'flex', alignItems: 'center', gap: 10, color: T.cream, fontSize: 15, margin: '14px 0', minHeight: 44 }}>
          <input type="checkbox" checked={onlySaved} onChange={e => setOnlySaved(e.target.checked)} style={{ width: 20, height: 20 }} />
          Only my saved dinners ({guest.favorites.length})
        </label>
      )}

      <p style={{ color: T.muted, fontSize: 13, margin: '14px 0' }} aria-live="polite">{shown.length} {shown.length === 1 ? 'dinner' : 'dinners'}</p>

      {shown.slice(0, 60).map(d => (
        <a key={d.id} href={`/explore/${d.id}`}
          onClick={(e) => { if (!(e.metaKey || e.ctrlKey)) { e.preventDefault(); navigate(`/explore/${d.id}`) } }}
          style={{ ...card, display: 'block', textDecoration: 'none', padding: '1rem 1.1rem', marginBottom: 10 }}>
          <div style={{ ...label, marginBottom: 4 }}>
            {d.c}{guest.completed[d.id] !== undefined ? ' · ✓ read' : ''}{guest.favorites.includes(d.id) ? ' · ♥' : ''}
          </div>
          <div style={{ ...body, fontSize: 17, fontWeight: 600 }}>{d.r}</div>
          <div style={{ color: T.muted, fontSize: 14, marginTop: 4, lineHeight: 1.5 }}>{d.v.length > 110 ? d.v.slice(0, 110).trim() + '…' : d.v}</div>
        </a>
      ))}
      {shown.length > 60 && <p style={{ color: T.muted, fontSize: 13, textAlign: 'center' }}>Showing the first 60 — search or choose a topic to narrow it down.</p>}
      {shown.length === 0 && <button style={ghost} onClick={() => { setQ(''); setCat(''); setOnlySaved(false) }}>Clear search</button>}
    </Page>
  )
}
