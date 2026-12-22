import { useState, useEffect, useMemo } from 'react'
import devotionals from '../data/comeToTheTable.json'
import { funnel } from '../lib/funnel'
import { navigate } from '../lib/navigate'

// "Come to the Table" -- one verse, one conversation, one prayer, for
// anyone, with no account, invitation code, install or onboarding.
//
// Privacy: this page is fully static. Nothing the visitor reads or
// says is typed into a field or sent anywhere; the only network calls
// are anonymous funnel counters (event name + random session id).
// Content is a curated subset of the app's own 354-dinner library
// (src/data/comeToTheTable.json), picked for being welcoming to
// someone who has never opened the app. The library itself is untouched.

const STEPS = ['verse', 'conversation', 'prayer', 'invite']

function pickToday() {
  const day = Math.floor(Date.now() / 86400000)
  return devotionals[day % devotionals.length]
}

export default function ComePage() {
  const d = useMemo(pickToday, [])
  const [step, setStep] = useState(0)

  useEffect(() => { funnel('come_view', null, { once: true }) }, [])

  useEffect(() => {
    document.title = 'Come to the Table — Dinner with Jesus'
    window.scrollTo(0, 0)
  }, [step])

  function next() {
    const n = step + 1
    if (STEPS[n] === 'conversation') funnel('come_verse_read', null, { once: true })
    if (STEPS[n] === 'invite') funnel('come_prayer_done', null, { once: true })
    setStep(n)
  }

  function goSignup(kind) {
    funnel('come_cta_click', kind)
    navigate(kind === 'create' ? '/app?mode=signup' : '/app')
  }

  const card = {
    background: '#1a2640', border: '0.5px solid rgba(201,168,76,0.3)', borderRadius: 12,
    padding: '1.25rem', marginBottom: '1rem', textAlign: 'left'
  }
  const label = { fontSize: 11, letterSpacing: '0.1em', textTransform: 'uppercase', color: '#C9A84C', marginBottom: 8 }
  const body = { fontSize: 17, lineHeight: 1.7, color: '#F5E6C8' }
  const button = {
    width: '100%', minHeight: 48, padding: '12px 16px', borderRadius: 10, border: 'none',
    background: '#C9A84C', color: '#0D1829', fontSize: 16, fontWeight: 600, cursor: 'pointer',
    fontFamily: 'Georgia, serif'
  }
  const ghost = { ...button, background: 'transparent', color: '#C9A84C', border: '0.5px solid rgba(201,168,76,0.5)', marginTop: 10 }

  return (
    <main style={{ background: '#0D1829', minHeight: '100vh', padding: '1.5rem 1.25rem 4rem', fontFamily: 'Georgia, serif' }}>
      <div style={{ maxWidth: 480, margin: '0 auto' }}>
        <header style={{ textAlign: 'center', marginBottom: '1.5rem' }}>
          <div style={{ fontSize: '1.5rem', color: '#C9A84C' }} aria-hidden="true">✝</div>
          <h1 style={{ fontSize: '1.2rem', fontWeight: 600, color: '#F5E6C8', margin: '0.25rem 0' }}>
            Come to the <span style={{ color: '#C9A84C' }}>Table</span>
          </h1>
          <p style={{ fontSize: 13, color: 'rgba(201,168,76,0.8)', margin: 0 }}>
            One verse. One conversation. One prayer. No sign-up.
          </p>
          <p style={{ fontSize: 12, color: '#8da0bd', margin: '8px 0 0' }} aria-live="polite">
            Step {Math.min(step + 1, 3)} of 3
          </p>
        </header>

        {step === 0 && (
          <section aria-labelledby="verse-h">
            <div style={card}>
              <div id="verse-h" style={label}>Tonight's verse · {d.verse_ref}</div>
              <p style={{ ...body, fontStyle: 'italic', margin: 0 }}>{d.verse_text}</p>
            </div>
            <div style={card}>
              <div style={label}>A little context</div>
              <p style={{ ...body, fontSize: 15, margin: 0 }}>{d.context_text}</p>
            </div>
            <p style={{ color: '#8da0bd', fontSize: 13, textAlign: 'center' }}>
              Read it out loud if you can — alone, or with whoever is at your table.
            </p>
            <button style={button} onClick={next}>I've read it</button>
          </section>
        )}

        {step === 1 && (
          <section aria-labelledby="conv-h">
            <div style={card}>
              <div id="conv-h" style={label}>One conversation</div>
              <p style={{ ...body, margin: 0 }}>{d.question}</p>
            </div>
            <p style={{ color: '#8da0bd', fontSize: 13, textAlign: 'center' }}>
              Take your time. Say it out loud, or just sit with it. Nothing you say here is recorded.
            </p>
            <button style={button} onClick={next}>We've talked about it</button>
          </section>
        )}

        {step === 2 && (
          <section aria-labelledby="prayer-h">
            <div style={card}>
              <div id="prayer-h" style={label}>One prayer</div>
              <p style={{ ...body, margin: 0 }}>{d.prayer}</p>
            </div>
            <p style={{ color: '#8da0bd', fontSize: 13, textAlign: 'center' }}>
              Pray it together, or make it your own.
            </p>
            <button style={button} onClick={next}>Amen</button>
          </section>
        )}

        {step === 3 && (
          <section aria-labelledby="invite-h">
            <div style={card}>
              <h2 id="invite-h" style={{ ...body, fontSize: 20, margin: '0 0 8px' }}>You've been to the table.</h2>
              <p style={{ ...body, fontSize: 15, margin: 0 }}>
                If it meant something, make it a rhythm. A free account lets you save your history and
                journal, get devotionals shaped to where you are, and start a Dinner Circle for your
                family or friends — so everyone prays and talks together, wherever they are.
              </p>
            </div>
            <button style={button} onClick={() => goSignup('create')}>Create my free account</button>
            <button style={ghost} onClick={() => goSignup('signin')}>I already have an account</button>
            <button style={{ ...ghost, border: 'none', textDecoration: 'underline' }}
              onClick={() => { setStep(0) }}>
              Come to the table again
            </button>
            <p style={{ color: '#8da0bd', fontSize: 12, textAlign: 'center', marginTop: 16 }}>
              Got an invitation code? Your invitation link opens your family's table directly.
            </p>
          </section>
        )}
      </div>
    </main>
  )
}
