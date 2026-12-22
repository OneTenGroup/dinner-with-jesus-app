// Pure helpers that turn Supabase auth results into something a person
// can act on. No React, no network -- unit tested in tests/authErrors.test.js.
//
// Account-enumeration rule: nothing here may reveal whether an email is
// registered. Supabase returns email_not_confirmed only AFTER the
// password matched, so surfacing it leaks nothing. A duplicate signup is
// deliberately classified as 'confirm' -- the same screen a brand-new
// signup sees.

export const MIN_PASSWORD_LENGTH = 6 // must match Auth > Providers > Email > minimum password length

function codeOf(error) {
  return String(error?.code || '').toLowerCase()
}

function msgOf(error) {
  return String(error?.message || '').toLowerCase()
}

export function isNetworkError(error) {
  if (!error) return false
  const name = String(error.name || '')
  const msg = msgOf(error)
  return (
    name === 'AuthRetryableFetchError' ||
    error.status === 0 ||
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('network request failed') ||
    msg.includes('load failed')
  )
}

// kind: network | invalid_credentials | email_not_confirmed | rate_limit |
//       weak_password | signup_disabled | invalid_email | unknown
export function describeAuthError(error, context = 'signin') {
  const code = codeOf(error)
  const msg = msgOf(error)

  if (isNetworkError(error)) {
    return {
      kind: 'network',
      message: "We couldn't reach the server. Check your connection and try again.",
      code: 'network'
    }
  }
  if (code === 'email_not_confirmed' || msg.includes('email not confirmed')) {
    return {
      kind: 'email_not_confirmed',
      message: "Your email isn't confirmed yet. Open the confirmation email we sent, or send a new one below.",
      code: 'email_not_confirmed'
    }
  }
  if (
    code === 'over_email_send_rate_limit' || code === 'over_request_rate_limit' ||
    code === 'over_sms_send_rate_limit' || error?.status === 429 || msg.includes('rate limit')
  ) {
    return {
      kind: 'rate_limit',
      message: 'Too many attempts right now. Please wait a few minutes and try again.',
      code: 'rate_limit'
    }
  }
  if (code === 'weak_password' || msg.includes('password should be') || msg.includes('weak password')) {
    return {
      kind: 'weak_password',
      message: error?.message || `Choose a password with at least ${MIN_PASSWORD_LENGTH} characters.`,
      code: 'weak_password'
    }
  }
  if (code === 'signup_disabled') {
    return { kind: 'signup_disabled', message: 'New sign-ups are paused right now. Please try again soon.', code: 'signup_disabled' }
  }
  if (code === 'validation_failed' || code === 'email_address_invalid' || msg.includes('invalid email') || msg.includes('unable to validate email')) {
    return { kind: 'invalid_email', message: "That email address doesn't look right. Please check it.", code: 'invalid_email' }
  }
  if (context === 'signin' && (code === 'invalid_credentials' || msg.includes('invalid login credentials'))) {
    return { kind: 'invalid_credentials', message: 'Incorrect email or password.', code: 'invalid_credentials' }
  }
  if (context === 'signin' && error?.status === 400) {
    return { kind: 'invalid_credentials', message: 'Incorrect email or password.', code: 'invalid_credentials' }
  }
  if (code === 'unexpected_failure' || msg.includes('database error')) {
    return {
      kind: 'unknown',
      message: "We couldn't finish creating your account. Please try again in a moment, or email info@onetengroup.ai and we'll help.",
      code: 'server_error'
    }
  }
  return {
    kind: 'unknown',
    message: 'Something went wrong. Please try again, or email info@onetengroup.ai if it keeps happening.',
    code: 'unknown'
  }
}

// What did signUp actually produce?
//   'session'  -- Supabase signed the user straight in (confirmation off)
//   'confirm'  -- show "check your email". Includes the duplicate-email
//                 case (identities: []), which must look identical to a
//                 fresh signup to preserve enumeration protection.
//   'error'    -- a real failure
export function classifySignUp({ data, error }) {
  if (error) return { outcome: 'error', error }
  if (data?.session) return { outcome: 'session' }
  const duplicate = Array.isArray(data?.user?.identities) && data.user.identities.length === 0
  return { outcome: 'confirm', duplicate }
}

export function passwordProblem(password) {
  if (!password || password.length < MIN_PASSWORD_LENGTH) {
    return `Use at least ${MIN_PASSWORD_LENGTH} characters.`
  }
  return ''
}

export const RESEND_COOLDOWN_SECONDS = 60
