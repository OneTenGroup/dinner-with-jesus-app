import { useState, useEffect } from 'react'
import { useParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { loadLibrary } from '../lib/library'
import { funnel } from '../lib/funnel'
import { Page, DinnerView, T, body, button, ghost, navigate } from './public/ui'

// A Dinner Circle's table, opened by invitation code -- no account.
//
// What a guest can do: read the Circle's devotional for tonight end to
// end (verse, context, conversation, prayer), save it on their device, and
// follow along with the people at the table.
// What a guest cannot do, by design: see members, owners, journals or
// any other Circle information, or write to shared state (prayer
// rotation, absences). Those are member-only; get_guest_table_by_invite_code
// returns just the Circle's name and tonight's devotional, identically for
// a wrong code and an unknown one (no enumeration hint).
export default function GuestTablePage() {
  const { inviteCode } = useParams()
  const [dinner, setDinner] = useState(null)
  const [circle, setCircle] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let cancelled = false
    async function load() {
      setLoading(true); setError('')
      try {
        const { data, error: rpcError } = await supabase.rpc('get_guest_table_by_invite_code', { invite_code_input: inviteCode })
        if (cancelled) return
        if (rpcError || !data || data.length === 0) {
          setError('Table not found. Check your invitation code and try again.')
        } else if (!data[0].verse_ref) {
          setCircle(data[0].group_name)
          setError("Tonight's verse hasn't been set yet. Ask the table owner to set it first, or come to tonight's dinner on your own.")
        } else {
          const row = data[0]
          setCircle(row.group_name)
          // Match the shared library so favorites/progress use the real dinner id.
          let id = `circle-${row.verse_ref}`
          try {
            const lib = await loadLibrary()
            const m = lib.find(d => d.r === row.verse_ref)
            if (m) id = m.id
          } catch { /* synthetic id is fine */ }
          setDinner({
            id,
            r: row.verse_ref, c: row.category || 'Dinner',
            v: row.verse_text, x: row.context_text,
            q: [row.question_level_1, row.question_level_2].filter(Boolean),
            p: row.prayer_level_1
          })
          funnel('join_view', null, { once: true })
        }
      } catch {
        if (!cancelled) setError('Could not load the table. Please check your connection and try again.')
      }
      if (!cancelled) setLoading(false)
    }
    load()
    return () => { cancelled = true }
  }, [inviteCode])

  return (
    <Page back={{ href: '/join', label: 'Join' }}>
      {loading && <p style={{ ...body, textAlign: 'center', color: T.muted }} role="status">Setting the table…</p>}

      {!loading && error && (
        <div style={{ textAlign: 'center' }}>
          <div style={{ fontSize: '2rem', marginBottom: 12 }} aria-hidden="true">🍽️</div>
          <p style={{ ...body, fontSize: 16 }} role="alert">{error}</p>
          <button style={{ ...button, marginTop: 20 }} onClick={() => navigate('/come')}>Begin Tonight's Dinner instead</button>
          <button style={ghost} onClick={() => navigate('/join')}>Try another code</button>
        </div>
      )}

      {dinner && (
        <DinnerView
          dinner={dinner}
          heading={
            <div style={{ textAlign: 'center', margin: '0 0 4px' }}>
              <h1 style={{ ...body, fontSize: 20, margin: 0 }}>You're at {circle}'s table</h1>
              <p style={{ color: T.muted, fontSize: 13, margin: '4px 0 0' }}>Tonight's dinner — read along with everyone at the table.</p>
            </div>
          }
          onExplore={() => navigate('/explore')}
        />
      )}
    </Page>
  )
}
