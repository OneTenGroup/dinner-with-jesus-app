import { createContext, useContext, useEffect, useRef, useState, useCallback } from 'react'
import { supabase } from '../lib/supabase'
import { getAuthRedirectOrigin, getEmailRedirectUrl } from '../lib/nativeBridge'
import { loadProfile } from '../lib/profileLoader'

const AuthContext = createContext({})

// authStatus:    loading | signedOut | signedIn
// profileStatus: idle | loading | ready | missing | error
export function AuthProvider({ children }) {
  const [user, setUser] = useState(null)
  const [profile, setProfile] = useState(null)
  const [authStatus, setAuthStatus] = useState('loading')
  const [profileStatus, setProfileStatus] = useState('idle')

  // The id of the user whose profile we are allowed to apply. Every
  // async result checks this before touching state, so a slow request
  // for user A can never land after user B signed in (account switching)
  // or after sign-out (logout race).
  const currentUserId = useRef(null)

  const refreshProfile = useCallback(async (target) => {
    if (!target) return
    setProfileStatus('loading')
    let result
    try {
      result = await loadProfile(supabase, target)
    } catch (error) {
      result = { status: 'error', error }
    }
    if (currentUserId.current !== target.id) return // stale: user changed or signed out
    if (result.status === 'ready') setProfile(result.profile)
    else setProfile(null)
    setProfileStatus(result.status)
  }, [])

  const applySession = useCallback((session) => {
    const nextUser = session?.user ?? null
    const nextId = nextUser?.id ?? null
    const changed = currentUserId.current !== nextId
    currentUserId.current = nextId
    setUser(nextUser)
    setAuthStatus(nextUser ? 'signedIn' : 'signedOut')
    if (!nextUser) {
      setProfile(null)
      setProfileStatus('idle')
      return
    }
    // Token refreshes re-fire this with the same user: only (re)load the
    // profile when the identity actually changed.
    if (changed) {
      setProfile(null)
      setProfileStatus('loading')
      // Deferred: supabase-js holds an internal lock while invoking the
      // auth callback, and awaiting another supabase call inside it can
      // deadlock. Never do database work synchronously in here.
      setTimeout(() => refreshProfile(nextUser), 0)
    }
  }, [refreshProfile])

  useEffect(() => {
    let cancelled = false
    supabase.auth.getSession()
      .then(({ data: { session } }) => { if (!cancelled) applySession(session) })
      .catch(() => { if (!cancelled) applySession(null) })

    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      applySession(session) // synchronous on purpose -- see applySession
    })
    return () => { cancelled = true; subscription.unsubscribe() }
  }, [applySession])

  async function signUp(email, password, name) {
    // emailRedirectTo must be explicit -- without it Supabase falls back
    // to the dashboard Site URL. getAuthRedirectOrigin() is the page's own
    // origin on web/Android, and the real production origin inside the
    // bundled iOS app (see src/lib/nativeBridge.js).
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: { data: { name }, emailRedirectTo: getEmailRedirectUrl() }
    })
    return { data, error }
  }

  async function resendConfirmation(email) {
    const { error } = await supabase.auth.resend({
      type: 'signup',
      email,
      options: { emailRedirectTo: getEmailRedirectUrl() }
    })
    return { error }
  }

  // Passwordless: emails a one-time sign-in link. Works for existing and
  // new addresses alike (a new address gets an account when the link is
  // used), and the response never reveals which -- enumeration safe.
  async function sendMagicLink(email) {
    const { error } = await supabase.auth.signInWithOtp({
      email,
      options: { shouldCreateUser: true, emailRedirectTo: getEmailRedirectUrl() }
    })
    return { error }
  }

  async function signIn(email, password) {
    const { data, error } = await supabase.auth.signInWithPassword({ email, password })
    return { data, error }
  }

  async function signOut() {
    // Clear local identity first so nothing from this user can render or
    // land after the network call returns.
    currentUserId.current = null
    setUser(null); setProfile(null); setProfileStatus('idle'); setAuthStatus('signedOut')
    await supabase.auth.signOut()
  }

  async function deleteAccount() {
    // delete_own_account() is a SECURITY DEFINER RPC (see
    // 20260726000001_self_service_account_deletion.sql) -- ordinary
    // authenticated roles have no grant on auth.users directly. It uses
    // auth.uid() as the only identity source and can never affect another
    // user's account.
    const { error } = await supabase.rpc('delete_own_account')
    if (error) return { error: error.message || 'Could not delete account' }
    await signOut()
    return { success: true }
  }

  async function updateProfile(updates) {
    const { error } = await supabase
      .from('profiles')
      .update(updates)
      .eq('id', user.id)
    if (!error) setProfile(prev => ({ ...prev, ...updates }))
    return { error }
  }

  return (
    <AuthContext.Provider value={{
      user, profile,
      // `loading` keeps its old meaning (initial session check) so existing
      // consumers are unchanged; the new statuses carry the detail.
      loading: authStatus === 'loading',
      authStatus, profileStatus,
      signUp, signIn, signOut, updateProfile, deleteAccount, resendConfirmation, sendMagicLink,
      refreshProfile: () => refreshProfile(user)
    }}>
      {children}
    </AuthContext.Provider>
  )
}

export const useAuth = () => useContext(AuthContext)
