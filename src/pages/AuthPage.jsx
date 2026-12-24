import { useState, useEffect, useRef } from 'react'
import { useAuth } from '../context/AuthContext'
import { supabase } from '../lib/supabase'
import { getAuthRedirectOrigin } from '../lib/nativeBridge'
import { funnel } from '../lib/funnel'
import { linkTo } from '../lib/navigate'
import {
  describeAuthError, classifySignUp, passwordProblem,
  MIN_PASSWORD_LENGTH, RESEND_COOLDOWN_SECONDS
} from '../lib/authErrors'

const SUPPORT_EMAIL = 'info@onetengroup.ai'

function PasswordField({ id, label, value, onChange, autoComplete, hint, describedBy }) {
  const [shown, setShown] = useState(false)
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <div className="pw-wrap">
        <input
          id={id} type={shown ? 'text' : 'password'} value={value}
          onChange={onChange} autoComplete={autoComplete} required
          minLength={MIN_PASSWORD_LENGTH} aria-describedby={hint ? describedBy : undefined}
          autoCapitalize="none" autoCorrect="off" spellCheck={false}
        />
        <button type="button" className="pw-toggle" onClick={() => setShown(s => !s)}
          aria-label={shown ? 'Hide password' : 'Show password'} aria-pressed={shown}>
          {shown ? 'Hide' : 'Show'}
        </button>
      </div>
      {hint && <div id={describedBy} className="field-hint">{hint}</div>}
    </div>
  )
}

export default function AuthPage() {
  const { signIn, signUp, resendConfirmation, sendMagicLink } = useAuth()
  const [mode, setMode] = useState(() =>
    new URLSearchParams(window.location.search).get('mode') === 'signup' ? 'signup' : 'signin')
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState(null) // { message, kind }
  const [loading, setLoading] = useState(false)
  const [checkEmail, setCheckEmail] = useState(false)
  const [resetSent, setResetSent] = useState(false)
  const [resetEmail, setResetEmail] = useState('')
  const [showReset, setShowReset] = useState(false)
  const [resetLoading, setResetLoading] = useState(false)
  const [resendNote, setResendNote] = useState('')
  const [magic, setMagic] = useState(false)
  const [magicSent, setMagicSent] = useState(false)
  const [cooldown, setCooldown] = useState(0)
  const errorRef = useRef(null)

  useEffect(() => { funnel('app_entry', null, { once: true }) }, [])

  useEffect(() => {
    if (cooldown <= 0) return
    const t = setTimeout(() => setCooldown(c => c - 1), 1000)
    return () => clearTimeout(t)
  }, [cooldown])

  useEffect(() => { if (error && errorRef.current) errorRef.current.focus() }, [error])

  function fail(err, context) {
    const d = describeAuthError(err, context)
    setError({ message: d.message, kind: d.kind })
    return d
  }

  async function handleSubmit(e) {
    e.preventDefault()
    if (loading) return
    setError(null); setResendNote('')

    if (mode === 'signup') {
      if (!name.trim()) { setError({ message: 'Please enter your name.', kind: 'validation' }); return }
      const pw = passwordProblem(password)
      if (pw) { setError({ message: pw, kind: 'validation' }); return }
      setLoading(true)
      funnel('signup_submit')
      let result
      try {
        result = classifySignUp(await signUp(email.trim(), password, name.trim()))
      } catch (err) {
        result = { outcome: 'error', error: err }
      }
      if (result.outcome === 'error') {
        const d = fail(result.error, 'signup')
        funnel('signup_error', d.code)
      } else if (result.outcome === 'session') {
        // Confirmation is off: Supabase already signed the user in and
        // AuthContext picks the session up. Nothing to show here.
        funnel('signup_ok', 'session')
      } else {
        // Same screen for a new signup and for an already-registered
        // email (enumeration protection). The copy covers both.
        funnel(result.duplicate ? 'signup_duplicate' : 'signup_ok', 'confirm')
        setCooldown(RESEND_COOLDOWN_SECONDS)
        setCheckEmail(true)
      }
      setLoading(false)
    } else {
      setLoading(true)
      let res
      try {
        res = await signIn(email.trim(), password)
      } catch (err) {
        res = { error: err }
      }
      if (res.error) {
        const d = fail(res.error, 'signin')
        funnel(d.kind === 'email_not_confirmed' ? 'login_unconfirmed' : 'login_error', d.code)
      } else {
        funnel('login_ok')
      }
      setLoading(false)
    }
  }

  async function handleResend() {
    if (cooldown > 0 || !email.trim()) return
    setResendNote(''); setError(null)
    setCooldown(RESEND_COOLDOWN_SECONDS)
    funnel('confirm_resend')
    let res
    try { res = await resendConfirmation(email.trim()) } catch (err) { res = { error: err } }
    if (res.error) {
      const d = describeAuthError(res.error, 'signup')
      setResendNote(d.message)
    } else {
      setResendNote('A new confirmation email is on its way. Check your spam or promotions folder too.')
    }
  }

  async function handleMagic(e) {
    e.preventDefault()
    if (loading || !email.trim()) return
    setError(null); setLoading(true)
    let res
    try { res = await sendMagicLink(email.trim()) } catch (err) { res = { error: err } }
    if (res.error) {
      const d = fail(res.error, 'signin')
      funnel('magic_link_error', d.code)
    } else {
      funnel('magic_link_sent')
      setCooldown(RESEND_COOLDOWN_SECONDS)
      setMagicSent(true)
    }
    setLoading(false)
  }

  async function handleResetPassword(e) {
    e.preventDefault()
    if (!resetEmail.trim() || resetLoading) return
    setError(null); setResetLoading(true)
    // Sends the user straight to the dedicated /reset-password route
    // (see ResetPasswordPage.jsx / App.jsx's path check).
    let res
    try {
      res = await supabase.auth.resetPasswordForEmail(resetEmail.trim(), {
        redirectTo: `${getAuthRedirectOrigin()}/reset-password`
      })
    } catch (err) { res = { error: err } }
    if (res.error) fail(res.error, 'reset')
    else setResetSent(true)
    setResetLoading(false)
  }

  const errorBox = error && (
    <div className="auth-error" role="alert" tabIndex={-1} ref={errorRef}>
      {error.message}
      {error.kind === 'email_not_confirmed' && (
        <div style={{ marginTop: 8 }}>
          <button type="button" className="btn-ghost" style={{ padding: 0 }}
            onClick={handleResend} disabled={cooldown > 0}>
            {cooldown > 0 ? `Send again in ${cooldown}s` : 'Send a new confirmation email'}
          </button>
          {resendNote && <div className="field-hint" role="status">{resendNote}</div>}
        </div>
      )}
    </div>
  )

  if (checkEmail) {
    return (
      <div className="auth-wrap">
        <div style={{ fontSize: '2.5rem', marginBottom: '1rem' }} aria-hidden="true">📬</div>
        <h2 style={{ fontFamily: 'Lora, serif', color: 'var(--white)', marginBottom: '0.5rem' }}>
          Check your email
        </h2>
        <p style={{ color: 'var(--silver)', fontSize: '14px', maxWidth: '300px', lineHeight: 1.7 }}>
          We sent a message to <strong style={{ color: 'var(--cream)' }}>{email}</strong>.
          Open it and tap the confirmation link, then come back here to sign in.
        </p>
        <p style={{ color: 'var(--silver)', fontSize: '13px', maxWidth: '300px', lineHeight: 1.7, marginTop: 8 }}>
          It can take a few minutes. Check spam or promotions. If you already have an account with this
          email, just sign in or reset your password.
        </p>
        <div role="status" className="field-hint" style={{ minHeight: 20 }}>{resendNote}</div>
        <button className="btn btn-gold" style={{ marginTop: 8 }} onClick={handleResend} disabled={cooldown > 0}>
          {cooldown > 0 ? `Send again in ${cooldown}s` : 'Send the email again'}
        </button>
        <button className="btn-ghost" style={{ marginTop: '0.75rem' }}
          onClick={() => { setCheckEmail(false); setMode('signup'); setResendNote('') }}>
          Wrong email? Go back and fix it
        </button>
        <button className="btn-ghost" onClick={() => { setCheckEmail(false); setMode('signin'); setResendNote('') }}>
          Back to sign in
        </button>
        <p className="field-hint" style={{ marginTop: '1rem', maxWidth: 300 }}>
          Still nothing? Email <a href={`mailto:${SUPPORT_EMAIL}`} style={{ color: 'var(--gold)' }}>{SUPPORT_EMAIL}</a> and
          we'll help you in.
        </p>
      </div>
    )
  }

  if (magic) {
    return (
      <div className="auth-wrap">
        <div className="auth-logo">
          <div className="cross" style={{ width: 24, height: 24 }}></div>
          <h1 className="auth-title">Dinner with <span>Jesus</span></h1>
        </div>
        {magicSent ? (
          <>
            <div style={{ fontSize: '2.5rem', marginBottom: '1rem' }} aria-hidden="true">📬</div>
            <h2 style={{ fontFamily: 'Lora, serif', color: 'var(--white)', marginBottom: '0.5rem' }}>Check your email</h2>
            <p style={{ color: 'var(--silver)', fontSize: '14px', maxWidth: '300px', lineHeight: 1.7 }}>
              We sent a sign-in link to <strong style={{ color: 'var(--cream)' }}>{email}</strong>. Tap it on this device and you're in.
              It can take a few minutes; check spam too.
            </p>
            <button className="btn btn-gold" style={{ marginTop: 12 }} disabled={cooldown > 0}
              onClick={(e) => { setMagicSent(false); handleMagic(e) }}>
              {cooldown > 0 ? `Send again in ${cooldown}s` : 'Send the link again'}
            </button>
            <button className="btn-ghost" onClick={() => { setMagic(false); setMagicSent(false) }}>Use a password instead</button>
          </>
        ) : (
          <>
            <p className="auth-sub">No password needed. We'll email you a one-time link.</p>
            <form className="auth-form" onSubmit={handleMagic}>
              <div className="field">
                <label htmlFor="magic-email">Email address</label>
                <input id="magic-email" type="email" value={email} autoComplete="email" inputMode="email"
                  autoCapitalize="none" autoCorrect="off" spellCheck={false}
                  onChange={e => setEmail(e.target.value)} required />
              </div>
              {errorBox}
              <button type="submit" className="btn btn-gold" disabled={loading}>{loading ? 'Sending…' : 'Email me a sign-in link'}</button>
            </form>
            <div className="auth-switch" style={{ marginTop: '1rem' }}>
              <button onClick={() => { setMagic(false); setError(null) }}>Use a password instead</button>
            </div>
          </>
        )}
      </div>
    )
  }

  if (showReset) {
    return (
      <div className="auth-wrap">
        <div className="auth-logo">
          <div className="cross" style={{ width: 24, height: 24 }}></div>
          <h1 className="auth-title">Dinner with <span>Jesus</span></h1>
        </div>

        {resetSent ? (
          <>
            <div style={{ fontSize: '2.5rem', marginBottom: '1rem' }} aria-hidden="true">📬</div>
            <h2 style={{ fontFamily: 'Lora, serif', color: 'var(--white)', marginBottom: '0.5rem' }}>
              Check your email
            </h2>
            <p style={{ color: 'var(--silver)', fontSize: '14px', maxWidth: '300px', lineHeight: 1.7 }}>
              If an account exists for <strong style={{ color: 'var(--cream)' }}>{resetEmail}</strong>, a
              password reset link is on its way. It can take a few minutes; check spam too.
            </p>
            <button className="btn-ghost" style={{ marginTop: '1.5rem' }}
              onClick={() => { setShowReset(false); setResetSent(false); setResetEmail('') }}>
              Back to sign in
            </button>
          </>
        ) : (
          <>
            <p className="auth-sub">We'll send you a reset link.</p>
            <form className="auth-form" onSubmit={handleResetPassword}>
              <div className="field">
                <label htmlFor="reset-email">Email address</label>
                <input id="reset-email" type="email" value={resetEmail} autoComplete="email"
                  inputMode="email" autoCapitalize="none" autoCorrect="off"
                  onChange={e => setResetEmail(e.target.value)} required />
              </div>
              {errorBox}
              <button type="submit" className="btn btn-gold" disabled={resetLoading} style={{ marginTop: '4px' }}>
                {resetLoading ? 'Sending…' : 'Send reset link'}
              </button>
            </form>
            <div className="auth-switch" style={{ marginTop: '1rem' }}>
              <button onClick={() => { setShowReset(false); setError(null) }}>Back to sign in</button>
            </div>
          </>
        )}
      </div>
    )
  }

  return (
    <div className="auth-wrap">
      <div className="auth-logo">
        <div className="cross" style={{ width: 24, height: 24 }}></div>
        <h1 className="auth-title">Dinner with <span>Jesus</span></h1>
      </div>
      <p className="auth-sub">Not a ritual. A relationship.</p>

      <a href="/come" onClick={linkTo('/come')} className="come-link">Not ready for an account? Begin tonight's dinner — free, no sign-up →</a>

      <form className="auth-form" onSubmit={handleSubmit} noValidate={false}>
        {mode === 'signup' && (
          <div className="field">
            <label htmlFor="auth-name">Your name</label>
            <input id="auth-name" type="text" value={name} autoComplete="given-name"
              onChange={e => { if (!name) funnel('signup_start', null, { once: true }); setName(e.target.value) }}
              required />
          </div>
        )}
        <div className="field">
          <label htmlFor="auth-email">Email address</label>
          <input id="auth-email" type="email" value={email} autoComplete="email" inputMode="email"
            autoCapitalize="none" autoCorrect="off" spellCheck={false}
            onChange={e => setEmail(e.target.value)} required />
        </div>
        <PasswordField
          id="auth-password" label="Password" value={password}
          onChange={e => setPassword(e.target.value)}
          autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
          describedBy="pw-hint"
          hint={mode === 'signup' ? `At least ${MIN_PASSWORD_LENGTH} characters.` : null}
        />

        {errorBox}

        <button type="submit" className="btn btn-gold" disabled={loading} style={{ marginTop: '4px' }}>
          {loading ? 'One moment…' : mode === 'signup' ? 'Create my account' : 'Sign in'}
        </button>
      </form>

      <div style={{ marginTop: '0.75rem' }}>
        <button
          onClick={() => { setMagic(true); setError(null) }}
          style={{ background: 'none', border: 'none', color: 'var(--gold)', fontSize: '14px', cursor: 'pointer', textDecoration: 'underline', textUnderlineOffset: '2px', minHeight: 44 }}
        >
          Email me a sign-in link instead — no password
        </button>
      </div>

      {mode === 'signin' && (
        <div style={{ marginTop: '0.25rem' }}>
          <button
            onClick={() => { setShowReset(true); setResetEmail(email); setError(null) }}
            style={{ background: 'none', border: 'none', color: 'var(--silver)', fontSize: '13px', cursor: 'pointer', textDecoration: 'underline', textUnderlineOffset: '2px' }}
          >
            Forgot your password?
          </button>
        </div>
      )}

      <div className="auth-switch">
        {mode === 'signin' ? (
          <>Don't have an account?{' '}
            <button onClick={() => { setMode('signup'); setError(null); funnel('signup_start', null, { once: true }) }}>Sign up</button>
          </>
        ) : (
          <>Already have an account?{' '}
            <button onClick={() => { setMode('signin'); setError(null) }}>Sign in</button>
          </>
        )}
      </div>

      <p style={{ marginTop: '2rem', fontSize: '11px', color: 'var(--silver)', opacity: 0.6, lineHeight: 1.8 }}>
        Colossians 1:10<br />
        Built by <a href="https://onetengroup.ai" target="_blank" rel="noopener" style={{ color: 'var(--gold)', textDecoration: 'none' }}>OneTen Group</a>
      </p>
    </div>
  )
}
