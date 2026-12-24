// Supabase email links (confirm signup, sign-in link) return the session in
// the URL hash. On the web, supabase-js reads it when the page loads. Inside
// the bundled iOS app the page is already loaded when a Universal Link
// arrives (App.jsx pushes the URL into the running webview), so nothing
// would ever read the hash -- the person would tap their email link and
// stay signed out. This extracts the tokens so App.jsx can hand them to
// supabase.auth.setSession().

export function parseAuthHash(hash = '') {
  const params = new URLSearchParams(String(hash).replace(/^#/, ''))
  const access_token = params.get('access_token')
  const refresh_token = params.get('refresh_token')
  const type = params.get('type')
  // Recovery links are handled by ResetPasswordPage on its own route.
  if (access_token && refresh_token && type !== 'recovery') return { access_token, refresh_token }
  return null
}

export function hasAuthError(hash = '') {
  return /(^|[#&])error(_code|_description)?=/.test(String(hash))
}
