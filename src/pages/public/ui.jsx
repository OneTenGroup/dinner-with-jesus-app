import { useState, useEffect } from 'react'
import { funnel } from '../../lib/funnel'
import { slug } from '../../lib/library'
import { navigate, linkTo } from '../../lib/navigate'
import { isFavorite, toggleFavorite, markCompleted, noteVisit, readGuest } from '../../lib/guestStore'
import { loadLibrary } from '../../lib/library'
import { recommend } from '../../lib/recommend'

// Shared look for every public (no-account) screen. Same navy / gold /
// Georgia identity as the guest table page and the app itself.
export const T = {
  bg: '#0D1829', card: '#1a2640', gold: '#C9A84C', cream: '#F5E6C8', muted: '#8da0bd',
  border: '0.5px solid rgba(201,168,76,0.3)'
}

export const card = { background: T.card, border: T.border, borderRadius: 12, padding: '1.25rem', marginBottom: '1rem', textAlign: 'left' }
export const label = { fontSize: 11, letterSpacing: '0.1em', textTransform: 'uppercase', color: T.gold, marginBottom: 8 }
export const body = { fontSize: 17, lineHeight: 1.7, color: T.cream, margin: 0 }
export const button = {
  display: 'block', width: '100%', minHeight: 52, padding: '14px 16px', borderRadius: 10, border: 'none',
  background: T.gold, color: T.bg, fontSize: 17, fontWeight: 600, cursor: 'pointer',
  fontFamily: 'Georgia, serif', textAlign: 'center', textDecoration: 'none', boxSizing: 'border-box'
}
export const ghost = { ...button, background: 'transparent', color: T.gold, border: '0.5px solid rgba(201,168,76,0.5)', marginTop: 10 }

export function Page({ children, back }) {
  return (
    <main className="pub-page" style={{ background: T.bg, fontFamily: 'Georgia, serif' }}>
      <div style={{ maxWidth: 520, margin: '0 auto' }}>
        <header style={{ textAlign: 'center', marginBottom: '1.25rem', position: 'relative' }}>
          {back && (
            <a href={back.href} onClick={linkTo(back.href)}
              style={{ position: 'absolute', left: 0, top: 4, color: T.gold, fontSize: 14, textDecoration: 'none', minHeight: 44, display: 'flex', alignItems: 'center' }}>
              ← {back.label}
            </a>
          )}
          <div style={{ fontSize: '1.4rem', color: T.gold }} aria-hidden="true">✝</div>
          <div style={{ fontSize: '1.05rem', fontWeight: 600, color: T.cream }}>
            Dinner with <span style={{ color: T.gold }}>Jesus</span>
          </div>
        </header>
        {children}
      </div>
    </main>
  )
}

// A full dinner: Scripture -> conversation -> prayer -> amen.
// Never shows a sign-up prompt before the prayer is finished.
export function DinnerView({ dinner, heading, onExplore }) {
  const [step, setStep] = useState(0)
  const [depth, setDepth] = useState(1) // how many conversation questions are showing
  const [fav, setFav] = useState(() => isFavorite(dinner.id))
  const [next3, setNext3] = useState([])

  useEffect(() => {
    const { returning } = noteVisit()
    if (returning) funnel('guest_returning', null, { once: true })
    funnel('guest_dinner_started', slug(dinner.c))
    funnel('guest_topic', slug(dinner.c))
  }, [dinner.id])

  useEffect(() => { window.scrollTo(0, 0) }, [step])

  function next() {
    if (step === 2) {
      markCompleted(dinner.id)
      funnel('guest_dinner_completed', slug(dinner.c))
    }
    if (step === 2) {
      // After the prayer: suggest what to read next, computed on this device.
      loadLibrary().then(lib => setNext3(recommend(lib, readGuest(), { limit: 3, exclude: [dinner.id] }))).catch(() => {})
    }
    setStep(step + 1)
  }

  const nav = (
    <div style={{ textAlign: 'center', color: T.muted, fontSize: 12, margin: '0 0 12px' }} aria-live="polite">
      {step < 3 ? `Step ${step + 1} of 3 · ` : ''}{dinner.c}
    </div>
  )

  return (
    <>
      {heading}
      {nav}

      {step === 0 && (
        <section aria-labelledby="verse-h">
          <div style={card}>
            <div id="verse-h" style={label}>One verse · {dinner.r}</div>
            <p style={{ ...body, fontStyle: 'italic' }}>{dinner.v}</p>
          </div>
          <div style={card}>
            <div style={label}>A little context</div>
            <p style={{ ...body, fontSize: 15 }}>{dinner.x}</p>
          </div>
          <p style={{ color: T.muted, fontSize: 13, textAlign: 'center' }}>Read it out loud if you can — alone, or with whoever is at your table.</p>
          <button style={button} onClick={next}>I've read it</button>
        </section>
      )}

      {step === 1 && (
        <section aria-labelledby="conv-h">
          <div style={card}>
            <div id="conv-h" style={label}>One conversation</div>
            {dinner.q.slice(0, depth).map((q, i) => (
              <p key={i} style={{ ...body, marginTop: i ? 16 : 0, paddingTop: i ? 16 : 0, borderTop: i ? T.border : 'none' }}>{q}</p>
            ))}
          </div>
          {depth < dinner.q.length && (
            <button style={{ ...ghost, marginTop: 0, marginBottom: 12 }} onClick={() => setDepth(depth + 1)}>Go deeper</button>
          )}
          <p style={{ color: T.muted, fontSize: 13, textAlign: 'center' }}>Take your time. Nothing you say here is recorded.</p>
          <button style={button} onClick={next}>We've talked about it</button>
        </section>
      )}

      {step === 2 && (
        <section aria-labelledby="prayer-h">
          <div style={card}>
            <div id="prayer-h" style={label}>One prayer</div>
            <p style={body}>{dinner.p}</p>
          </div>
          <p style={{ color: T.muted, fontSize: 13, textAlign: 'center' }}>Pray it together, or make it your own.</p>
          <button style={button} onClick={next}>Amen</button>
        </section>
      )}

      {step === 3 && (
        <section aria-labelledby="done-h">
          <div style={card}>
            <h2 id="done-h" style={{ ...body, fontSize: 21, marginBottom: 8 }}>You've been to the table.</h2>
            <p style={{ ...body, fontSize: 15 }}>
              There's always a place for you here. Come back tomorrow — a new dinner is waiting — or explore any of the others whenever you like.
            </p>
          </div>
          {next3.length > 0 && (
            <div style={{ marginBottom: 14 }}>
              <div style={{ ...label, textAlign: 'center' }}>For you, next</div>
              {next3.map(d => (
                <a key={d.id} href={`/explore/${d.id}`} onClick={linkTo(`/explore/${d.id}`)}
                  style={{ ...card, display: 'block', textDecoration: 'none', padding: '0.9rem 1.1rem', marginBottom: 8 }}>
                  <div style={{ ...label, marginBottom: 2 }}>{d.c}</div>
                  <div style={{ ...body, fontSize: 16, fontWeight: 600 }}>{d.r}</div>
                </a>
              ))}
            </div>
          )}
          <button style={button} onClick={onExplore}>Explore all devotionals</button>
          <button style={ghost} onClick={() => setFav(toggleFavorite(dinner.id))} aria-pressed={fav}>
            {fav ? '♥ Saved on this device' : '♡ Save this dinner on this device'}
          </button>
          <button style={{ ...ghost, border: 'none', textDecoration: 'underline' }} onClick={() => { setStep(0); setDepth(1) }}>Read it again</button>
          <p style={{ color: T.muted, fontSize: 12, textAlign: 'center', marginTop: 20, lineHeight: 1.6 }}>
            Always free. No account needed. If you'd like your journal, history and favorites on every device, or to start a Dinner Circle for your family,{' '}
            <a href="/app?mode=signup" onClick={(e) => { funnel('come_cta_click', 'create'); linkTo('/app?mode=signup')(e) }} style={{ color: T.gold }}>create a free account</a>
            {' '}— entirely optional.
          </p>
        </section>
      )}
    </>
  )
}

export { navigate, linkTo }
