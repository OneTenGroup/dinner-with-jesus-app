import { supabase } from './supabase'
import { isNativeIOSApp } from './nativeBridge'

// Anonymous funnel counters. Sends ONLY: a whitelisted event name, a
// random per-browser-session id, the platform, and an optional short
// machine code (e.g. an auth error code). Never emails, user ids,
// prayer or journal text, or credentials. The server (log_funnel_event)
// re-validates every field and silently drops anything off-whitelist.
//
// Best-effort by design: until the migration is applied the RPC does not
// exist, the call fails, and nothing visible happens.

const SESSION_KEY = 'dwj_funnel_sid'

function sessionId() {
  try {
    let id = sessionStorage.getItem(SESSION_KEY)
    if (!id) {
      id = (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`)
      sessionStorage.setItem(SESSION_KEY, id)
    }
    return id
  } catch {
    return `nosession-${Math.random().toString(16).slice(2, 10)}`
  }
}

function platform() {
  if (isNativeIOSApp()) return 'ios'
  return /android/i.test(navigator.userAgent || '') ? 'android' : 'web'
}

const sentOnce = new Set()

export function funnel(event, detail = null, { once = false } = {}) {
  if (once) {
    if (sentOnce.has(event)) return
    sentOnce.add(event)
  }
  try {
    const code = detail && /^[a-z0-9_]{1,40}$/.test(detail) ? detail : null
    Promise.resolve(
      supabase.rpc('log_funnel_event', {
        p_event: event, p_session: sessionId(), p_platform: platform(), p_detail: code
      })
    ).catch(() => {})
  } catch {
    /* analytics must never break the app */
  }
}
