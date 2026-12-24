import { useEffect } from 'react'
import { funnel } from '../lib/funnel'
import { T, body, button, ghost, navigate, linkTo } from './public/ui'

// What a signed-out visitor sees at /app. Three doors, no account
// required for any of them, and a quiet sign-in link underneath.
export default function WelcomePage() {
  useEffect(() => { funnel('app_entry', null, { once: true }) }, [])
  return (
    <main style={{ background: T.bg, minHeight: '100%', padding: '2rem 1.5rem 3rem', fontFamily: 'Georgia, serif', textAlign: 'center' }}>
      <div style={{ maxWidth: 420, margin: '0 auto' }}>
        <div style={{ fontSize: '2rem', color: T.gold }} aria-hidden="true">✝</div>
        <h1 style={{ fontSize: '1.6rem', fontWeight: 600, color: T.cream, margin: '0.25rem 0 0.5rem' }}>
          Dinner with <span style={{ color: T.gold }}>Jesus</span>
        </h1>
        <p style={{ ...body, fontSize: 18, fontStyle: 'italic', margin: '0 0 6px' }}>There's always a place for you at His table.</p>
        <p style={{ color: T.muted, fontSize: 14, margin: '0 0 26px' }}>One verse. One conversation. One prayer. Always free. No account needed.</p>

        <button style={button} onClick={() => navigate('/come')}>Begin Tonight's Dinner</button>
        <button style={ghost} onClick={() => navigate('/explore')}>Explore All Devotionals</button>
        <button style={ghost} onClick={() => navigate('/join')}>Join a Dinner Circle</button>

        <p style={{ marginTop: 28, fontSize: 13, color: T.muted }}>
          Already have an account?{' '}
          <a href="/app?mode=signin" onClick={linkTo('/app?mode=signin')} style={{ color: T.gold }}>Sign in</a>
        </p>
        <p style={{ marginTop: 18, fontSize: 11, color: T.muted, opacity: 0.7, lineHeight: 1.8 }}>Colossians 1:10</p>
      </div>
    </main>
  )
}
