import { useState, useEffect } from 'react'
import { funnel } from '../lib/funnel'
import { Page, T, card, label, body, button, navigate } from './public/ui'

// "Join a Dinner Circle" -- a 6-character invitation code opens that
// Circle's table as a guest, with no account. The guest view
// (get_guest_table_by_invite_code) returns only tonight's devotional and
// the Circle's name; never members, owner or journals.
export default function JoinPage() {
  const [code, setCode] = useState('')
  const [err, setErr] = useState('')

  useEffect(() => {
    document.title = 'Join a Dinner Circle — Dinner with Jesus'
    funnel('join_view', null, { once: true })
  }, [])

  function submit(e) {
    e.preventDefault()
    const c = code.trim().toUpperCase().replace(/[^A-Z0-9]/g, '')
    if (c.length !== 6) { setErr('An invitation code is 6 letters and numbers. Please check it.'); return }
    navigate(`/table/${c}`)
  }

  return (
    <Page back={{ href: '/app', label: 'Home' }}>
      <h1 style={{ ...body, fontSize: 22, textAlign: 'center', margin: '0 0 8px' }}>Join a Dinner Circle</h1>
      <p style={{ color: T.muted, fontSize: 14, textAlign: 'center', margin: '0 0 18px', lineHeight: 1.6 }}>
        Enter the 6-character code someone shared with you. No account needed.
      </p>
      <form onSubmit={submit} style={card}>
        <label htmlFor="join-code" style={{ ...label, display: 'block' }}>Invitation code</label>
        <input id="join-code" value={code} onChange={e => { setCode(e.target.value); setErr('') }}
          autoComplete="off" autoCapitalize="characters" autoCorrect="off" spellCheck={false} maxLength={12}
          inputMode="text" aria-describedby={err ? 'join-err' : undefined}
          style={{ width: '100%', boxSizing: 'border-box', minHeight: 56, fontSize: 24, letterSpacing: '0.3em', textAlign: 'center', borderRadius: 10, border: T.border, background: T.bg, color: T.cream, fontFamily: 'Georgia, serif' }} />
        {err && <div id="join-err" role="alert" style={{ color: '#E57373', fontSize: 14, marginTop: 8 }}>{err}</div>}
        <button type="submit" style={{ ...button, marginTop: 14 }}>Join the table</button>
      </form>
      <p style={{ color: T.muted, fontSize: 13, textAlign: 'center', lineHeight: 1.6 }}>
        Want to start your own Dinner Circle for your family? That's the one thing that uses a free account.{' '}
        <a href="/app?mode=signup" onClick={(e) => { e.preventDefault(); navigate('/app?mode=signup') }} style={{ color: T.gold }}>Create one when you're ready.</a>
      </p>
    </Page>
  )
}
