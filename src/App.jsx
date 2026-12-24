import { useState, useEffect } from 'react'
import { Routes, Route } from 'react-router-dom'
import { useAuth } from './context/AuthContext'
import { useFamily } from './hooks/useFamily'
import { supabase } from './lib/supabase'
import { track } from './lib/analytics'
import AuthPage from './pages/AuthPage'
import OnboardingPage from './pages/OnboardingPage'
import HomePage from './pages/HomePage'
import TablePage from './pages/TablePage'
import StoryPage from './pages/StoryPage'
import JournalPage from './pages/JournalPage'
import SettingsPage from './pages/SettingsPage'
import KendylScene, { hasSeenThisSession } from './components/KendylScene'
import AdminPage from './pages/AdminPage'
import GuestTablePage from './pages/GuestTablePage'
import ResetPasswordPage from './pages/ResetPasswordPage'
import ComePage from './pages/ComePage'
import ExplorePage from './pages/ExplorePage'
import JoinPage from './pages/JoinPage'
import WelcomePage from './pages/WelcomePage'
import { syncGuestState } from './lib/guestSync'
import { funnel } from './lib/funnel'
import { parseAuthHash } from './lib/authLinks'
import { setUpdateBusy, registerUpdateNotifyHandler, applyUpdateNow } from './lib/appUpdate'
import { hideSplashScreen, configureStatusBar, installExternalLinkHandler, isNativeIOSApp } from './lib/nativeBridge'

export default function App() {
  const { user, profile, loading, profileStatus, refreshProfile, signOut } = useAuth()
  const { members, group, loading: familyLoading } = useFamily()
  const [activeTab, setActiveTab] = useState('home')
  const [atTable, setAtTable] = useState(false)
  const [stats, setStats] = useState({ conversations: 0 })
  const [onboardingDone, setOnboardingDone] = useState(false)
  const [showKendyl, setShowKendyl] = useState(false)
  const [kendylDismissed, setKendylDismissed] = useState(false)
  const [showAdmin, setShowAdmin] = useState(false)
  const [appReady, setAppReady] = useState(false)
  const [isAdmin, setIsAdmin] = useState(false)
  const [updateReady, setUpdateReady] = useState(false)
  const [deepLinkTick, setDeepLinkTick] = useState(0)

  // Admin status is verified against the database, never assumed from the client.
  // Deny by default: if the check errors (e.g. the is_admin() function isn't
  // deployed yet) or hasn't resolved, isAdmin stays false.
  useEffect(() => {
    if (!user) { setIsAdmin(false); return }
    let cancelled = false
    supabase.rpc('is_admin').then(({ data, error }) => {
      if (cancelled) return
      if (error) {
        console.warn('[admin-check] is_admin() check failed — denying admin access by default.', error.message)
        setIsAdmin(false)
        return
      }
      setIsAdmin(data === true)
    })
    return () => { cancelled = true }
  }, [user])

  // Merge this device's guest favorites/progress into the account once
  // per sign-in (set union by dinner id, so no duplicates). Silent no-op
  // if the server function isn't available.
  useEffect(() => {
    if (user && profileStatus === 'ready') syncGuestState(supabase)
  }, [user?.id, profileStatus])

  // Safety timeout — never hang forever on cold start
  // Forces app to show after 5 seconds no matter what
  useEffect(() => {
    const timeout = setTimeout(() => {
      setAppReady(true)
    }, 5000)
    return () => clearTimeout(timeout)
  }, [])

  // Mark app ready when both auth and family have resolved
  useEffect(() => {
    if (!loading && !familyLoading) {
      setAppReady(true)
    }
  }, [loading, familyLoading])

  // Native-shell setup (iOS Capacitor only -- no-op on web/Android, see
  // src/lib/nativeBridge.js). External link interception is wired once;
  // the native splash screen hands off to this same appReady moment the
  // web loading state already uses, so there is no separate native
  // loading flash before or after it.
  useEffect(() => {
    installExternalLinkHandler()
  }, [])

  useEffect(() => {
    if (appReady) {
      hideSplashScreen()
      configureStatusBar()
    }
  }, [appReady])

  // Show KendylScene once app is ready and user is logged in -- once per
  // app session (sessionStorage), not once per calendar day. Runs only
  // on mount and when appReady/user actually change, and
  // hasSeenThisSession()/kendylDismissed together mean a normal
  // re-render (e.g. from unrelated state changes elsewhere in the app)
  // can never re-trigger it within the same session.
  useEffect(() => {
    if (appReady && user && !hasSeenThisSession() && !kendylDismissed) {
      setShowKendyl(true)
    }
  }, [appReady, user])

  // Load real conversation count
  useEffect(() => {
    if (!user) return
    track('app_opened')
    async function loadStats() {
      try {
        const { count } = await supabase
          .from('verse_history')
          .select('*', { count: 'exact', head: true })
          .eq('user_id', user.id)
        setStats({ conversations: count || 0 })
      } catch (err) {}
    }
    loadStats()
  }, [user])

  useEffect(() => {
    function handleGoToSettings() { setActiveTab('settings') }
    window.addEventListener('dwj-go-to-settings', handleGoToSettings)
    return () => window.removeEventListener('dwj-go-to-settings', handleGoToSettings)
  }, [])

  // A pending PWA update defers its reload while atTable is true --
  // the same flag that already hides the bottom nav during the dinner
  // flow, reused here so a reload never interrupts someone mid-verse,
  // mid-question, or mid-prayer. See src/lib/appUpdate.js.
  useEffect(() => {
    setUpdateBusy(atTable)
  }, [atTable])

  useEffect(() => {
    registerUpdateNotifyHandler(() => setUpdateReady(true))
  }, [])

  // Universal Links land as a native "appUrlOpen" event, not a browser
  // navigation, since the bundled app's own webview never actually
  // requests https://flippingtables.ai/... over the network (see
  // docs/DWJ_IOS_APP_STORE_SUBMISSION.md's bundled-architecture note).
  // pushState updates the real window.location (so ResetPasswordPage's
  // own hash/query parsing still works unchanged) and deepLinkTick just
  // forces this component to re-render and re-check the pathname below
  // -- window.location.pathname itself is not React state.
  useEffect(() => {
    if (!isNativeIOSApp()) return
    let handle
    import('@capacitor/app').then(({ App: CapacitorApp }) => {
      CapacitorApp.addListener('appUrlOpen', (data) => {
        try {
          const incoming = new URL(data.url)
          // Confirm-signup / sign-in-link emails carry the session in the
          // hash. supabase-js only reads the hash at page load, which has
          // long since happened in this bundled webview, so establish the
          // session explicitly, then drop the tokens from the URL.
          const tokens = parseAuthHash(incoming.hash)
          if (tokens) {
            supabase.auth.setSession(tokens).catch(() => {})
            window.history.pushState({}, '', '/app')
          } else {
            window.history.pushState({}, '', incoming.pathname + incoming.search + incoming.hash)
          }
          setDeepLinkTick((n) => n + 1)
        } catch (err) {}
      }).then((h) => { handle = h })
    })
    return () => { handle && handle.remove() }
  }, [])

  // In-app navigation (src/lib/navigate.js) fires popstate; bump the tick
  // so the pathname checks below re-run. Also covers browser back/forward.
  useEffect(() => {
    const onPop = () => setDeepLinkTick((n) => n + 1)
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  // Public, no-account routes: tonight's dinner, the whole library, and
  // joining a Circle by code. Checked before every auth gate, like
  // /table/ and /reset-password.
  if (deepLinkTick >= 0) {
    const path = window.location.pathname
    if (path.startsWith('/come')) return <ComePage />
    if (path.startsWith('/explore')) return <ExplorePage />
    if (path.startsWith('/join')) return <JoinPage />
  }

  // Password-reset route — a dedicated path the branded reset email
  // links to directly, checked from the raw URL before any auth-state
  // logic runs at all. This is deliberately NOT derived from an async
  // Supabase event/session check at the routing level (that was the
  // previous, race-prone approach) -- arriving at this exact path only
  // ever happens via a reset email, so the path itself is the routing
  // signal. ResetPasswordPage handles the async recovery-session
  // detection internally. deepLinkTick is read (not just set) so this
  // check re-runs after a Universal Link arrives mid-session.
  if (deepLinkTick >= 0 && window.location.pathname.startsWith('/reset-password')) {
    return <ResetPasswordPage />
  }

  // Guest table route — no auth required
  if (deepLinkTick >= 0 && window.location.pathname.startsWith('/table/')) {
    return (
      <Routes>
        <Route path="/table/:inviteCode" element={<GuestTablePage />} />
      </Routes>
    )
  }

  // Wait for app to be ready — max 5 seconds
  if (!appReady) {
    return (
      <div style={{ background: 'var(--bg)', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', gap: '1rem' }}>
        <div style={{ fontSize: '2rem', animation: 'pulse 2s ease-in-out infinite' }}>✝️</div>
        <p style={{ color: 'var(--silver)', fontSize: '14px' }}>Dinner with Jesus</p>
        <style>{`@keyframes pulse { 0%,100%{opacity:0.4} 50%{opacity:1} }`}</style>
      </div>
    )
  }

  if (!user) {
    // Signed-out visitors land on the welcome doors (tonight's dinner,
    // explore, join a Circle). The sign-in form is one quiet tap away,
    // and is shown directly when a link asks for it (?mode=) or when an
    // auth redirect brought an error back in the URL hash.
    const wantsAuth = new URLSearchParams(window.location.search).has('mode') || window.location.hash.includes('error')
    return wantsAuth ? <AuthPage /> : <WelcomePage />
  }

  // Signed in but the profile isn't usable yet. Never fall through to the
  // app with profile === null (that silently skipped onboarding before).
  if (profileStatus === 'loading' || profileStatus === 'idle') {
    return (
      <div role="status" style={{ background: 'var(--bg)', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', gap: '1rem' }}>
        <div style={{ fontSize: '2rem' }} aria-hidden="true">✝️</div>
        <p style={{ color: 'var(--silver)', fontSize: '14px' }}>Setting your table…</p>
      </div>
    )
  }
  if (profileStatus === 'missing' || profileStatus === 'error') {
    return (
      <div className="auth-wrap">
        <h2 style={{ fontFamily: 'Lora, serif', color: 'var(--white)', marginBottom: '0.5rem' }}>
          {profileStatus === 'error' ? "We couldn't load your account" : "We're finishing setting up your account"}
        </h2>
        <p style={{ color: 'var(--silver)', fontSize: '14px', maxWidth: '300px', lineHeight: 1.7 }}>
          {profileStatus === 'error'
            ? 'This is usually a weak connection. Your account and history are safe.'
            : "Your sign-in worked, but we couldn't create your profile just yet. Your account is safe."}
        </p>
        <button className="btn btn-gold" style={{ marginTop: '1rem' }} onClick={() => refreshProfile()}>Try again</button>
        <button className="btn-ghost" onClick={() => signOut()}>Sign out</button>
        <p className="field-hint" style={{ marginTop: '1rem', maxWidth: 300 }}>
          Still stuck? Email <a href="mailto:info@onetengroup.ai" style={{ color: 'var(--gold)' }}>info@onetengroup.ai</a>.
        </p>
      </div>
    )
  }

  // KendylScene is checked before onboarding so it's the true opening
  // moment for a brand-new user too -- not just something returning
  // users see later. hasSeenThisSession() is false at the start of every
  // new app session, so a first-time user gets it right here, then flows
  // into onboarding once they dismiss it; a returning user flows into
  // Home the same way. Dismissing marks the session (not the day) seen,
  // so it won't reappear from in-app navigation or re-renders, but will
  // show again the next time the app is actually closed and reopened.
  if (showKendyl) {
    return (
      <KendylScene onEnter={() => {
        track('kendyl_dismissed')
        setShowKendyl(false)
        setKendylDismissed(true)
      }} />
    )
  }

  if (user && profile && !profile.onboarding_complete && !onboardingDone) {
    return (
      <OnboardingPage
        onComplete={(destination) => {
          setOnboardingDone(true)
          if (destination === 'table') {
            setActiveTab('table')
            setAtTable(true)
          }
        }}
      />
    )
  }

  function goToTable() {
    setActiveTab('table')
    setAtTable(true)
  }

  function handleLeaveTable() {
    setAtTable(false)
    setActiveTab('home')
  }

  const tabs = [
    { id: 'home', icon: '🏠', label: 'Home' },
    { id: 'story', icon: '📖', label: 'Story 1:10' },
    { id: 'table', icon: '🍽', label: 'Table' },
    { id: 'journal', icon: '📓', label: 'Journal' },
    { id: 'settings', icon: '⚙️', label: 'Settings' },
  ]

  return (
    <div className="app-shell">
      {showAdmin && <AdminPage onClose={() => setShowAdmin(false)} />}

      {/* A pending update only ever reaches this banner while busy
          (atTable, or actively typing a journal entry) -- otherwise it
          reloads on its own the moment the user isn't busy anymore, with
          no banner shown at all. This is the explicit "small notice"
          fallback for someone who stays on a busy screen a while. */}
      {updateReady && (
        <div style={{ position: 'absolute', top: 0, left: 0, right: 0, zIndex: 300, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10, background: 'var(--bg2)', borderBottom: '1px solid var(--border-gold)', padding: '8px 14px', fontSize: '12px', color: 'var(--silver)' }}>
          <span>A new version is ready.</span>
          <button
            onClick={applyUpdateNow}
            style={{ background: 'none', border: 'none', color: 'var(--gold)', fontSize: '12px', fontWeight: 600, cursor: 'pointer', textDecoration: 'underline', textUnderlineOffset: '2px', padding: 0 }}
          >
            Refresh now
          </button>
        </div>
      )}

      <div style={{ display: activeTab === 'home' ? 'block' : 'none', height: '100%', overflow: 'auto' }}>
        <HomePage
          onGoToTable={goToTable}
          activeMembers={members}
          setActiveMembers={() => {}}
          allMembers={members}
          stats={stats}
        />
      </div>

      <div style={{ display: activeTab === 'story' ? 'block' : 'none', height: '100%', overflow: 'auto' }}>
        <StoryPage />
      </div>

      <div style={{ display: activeTab === 'table' ? 'block' : 'none', height: '100%', overflow: 'auto' }}>
        <TablePage onLeaveTable={handleLeaveTable} />
      </div>

      <div style={{ display: activeTab === 'journal' ? 'block' : 'none', height: '100%', overflow: 'auto' }}>
        <JournalPage />
      </div>

      <div style={{ display: activeTab === 'settings' ? 'block' : 'none', height: '100%', overflow: 'auto' }}>
        <SettingsPage
          isAdmin={isAdmin}
          onOpenAdmin={() => setShowAdmin(true)}
        />
      </div>

      {/* Always rendered, including while atTable -- a user must always
          have an obvious route to Home, Table, Journal, and Settings
          without relying on browser controls or the "Leave the Table"
          ritual. Full-screen overlays within TablePage (the blessing
          screen, the full-prayer overlay) already render above this
          via position:fixed, so this doesn't compete with those
          deliberate immersive moments -- it's just no longer hidden
          for the rest of the Table screen. */}
      <nav className="bottom-nav">
        {tabs.map(t => (
          <button
            key={t.id}
            className={`nav-item ${activeTab === t.id ? 'active' : ''}`}
            onClick={() => {
              setActiveTab(t.id)
              track('tab_opened', { tab: t.id })
              if (t.id === 'table') setAtTable(true)
            }}
          >
            <span className="nav-icon">{t.icon}</span>
            <span className="nav-label">{t.label}</span>
          </button>
        ))}
      </nav>
    </div>
  )
}
