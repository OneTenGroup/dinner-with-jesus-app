import { useState, useEffect } from 'react'
import { loadLibrary, tonightsDinner } from '../lib/library'
import { funnel } from '../lib/funnel'
import { Page, DinnerView, T, body, button, navigate } from './public/ui'

// "Begin Tonight's Dinner" -- opens straight into tonight's verse.
// No account, invitation code, install or onboarding. Everyone sees the
// same dinner on the same date.
export default function ComePage() {
  const [dinner, setDinner] = useState(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    document.title = "Tonight's Dinner — Dinner with Jesus"
    funnel('come_view', null, { once: true })
    loadLibrary().then(l => setDinner(tonightsDinner(l))).catch(() => setFailed(true))
  }, [])

  return (
    <Page back={{ href: '/app', label: 'Home' }}>
      {!dinner && !failed && <p style={{ ...body, textAlign: 'center', color: T.muted }} role="status">Setting the table…</p>}
      {failed && (
        <div style={{ textAlign: 'center' }}>
          <p style={body}>We couldn't load tonight's dinner. Please check your connection.</p>
          <button style={{ ...button, marginTop: 16 }} onClick={() => window.location.reload()}>Try again</button>
        </div>
      )}
      {dinner && (
        <DinnerView
          dinner={dinner}
          heading={<h1 style={{ ...body, fontSize: 20, textAlign: 'center', margin: '0 0 4px' }}>Tonight's dinner</h1>}
          onExplore={() => navigate('/explore')}
        />
      )}
    </Page>
  )
}
