import { describe, it, expect, vi } from 'vitest'
import { describeAuthError, classifySignUp, passwordProblem, isNetworkError, MIN_PASSWORD_LENGTH } from '../src/lib/authErrors.js'
import { loadProfile } from '../src/lib/profileLoader.js'

describe('describeAuthError', () => {
  it('network failures are never reported as wrong passwords', () => {
    for (const e of [{ name: 'AuthRetryableFetchError', status: 0, message: 'Failed to fetch' }, { message: 'Load failed' }, { message: 'TypeError: NetworkError when attempting to fetch resource.' }]) {
      expect(isNetworkError(e)).toBe(true)
      expect(describeAuthError(e).kind).toBe('network')
    }
  })
  it('unconfirmed email is distinct from invalid credentials', () => {
    expect(describeAuthError({ code: 'email_not_confirmed', status: 400, message: 'Email not confirmed' }).kind).toBe('email_not_confirmed')
    expect(describeAuthError({ code: 'invalid_credentials', status: 400, message: 'Invalid login credentials' }).kind).toBe('invalid_credentials')
  })
  it('rate limits are recognised by code, status and message', () => {
    expect(describeAuthError({ code: 'over_email_send_rate_limit', status: 429 }).kind).toBe('rate_limit')
    expect(describeAuthError({ status: 429, message: 'x' }).kind).toBe('rate_limit')
    expect(describeAuthError({ message: 'email rate limit exceeded' }).kind).toBe('rate_limit')
  })
  it('weak passwords pass the server message through', () => {
    const d = describeAuthError({ code: 'weak_password', message: 'Password should be at least 8 characters.' }, 'signup')
    expect(d.kind).toBe('weak_password')
    expect(d.message).toContain('at least 8')
  })
  it('a database failure during signup gets a helpful, non-technical message', () => {
    const d = describeAuthError({ status: 500, code: 'unexpected_failure', message: 'Database error saving new user' }, 'signup')
    expect(d.message).toMatch(/info@onetengroup\.ai/)
    expect(d.message).not.toMatch(/database/i)
  })
  it('never echoes raw unknown errors', () => {
    const d = describeAuthError({ message: 'pg: relation "secret_table" does not exist' })
    expect(d.message).not.toMatch(/secret_table/)
  })
})

describe('classifySignUp (account-enumeration safe)', () => {
  it('new signup needing confirmation', () => {
    expect(classifySignUp({ data: { user: { identities: [{}] }, session: null }, error: null })).toEqual({ outcome: 'confirm', duplicate: false })
  })
  it('duplicate email produces the SAME outcome as a new signup', () => {
    const dup = classifySignUp({ data: { user: { identities: [] }, session: null }, error: null })
    expect(dup.outcome).toBe('confirm')
  })
  it('immediate session when confirmation is off', () => {
    expect(classifySignUp({ data: { user: {}, session: { access_token: 't' } }, error: null }).outcome).toBe('session')
  })
  it('errors surface as errors', () => {
    expect(classifySignUp({ data: null, error: { message: 'x' } }).outcome).toBe('error')
  })
})

describe('passwordProblem', () => {
  it('matches the advertised minimum', () => {
    expect(passwordProblem('a'.repeat(MIN_PASSWORD_LENGTH - 1))).not.toBe('')
    expect(passwordProblem('a'.repeat(MIN_PASSWORD_LENGTH))).toBe('')
  })
})

// A tiny chainable fake of the supabase client.
function fakeSupabase({ selects, rpc, insert }) {
  const sel = [...selects]
  return {
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => sel.shift() }) }),
      insert: vi.fn(async (row) => insert?.(row) ?? { error: null })
    }),
    rpc: vi.fn(async () => rpc?.() ?? { error: null })
  }
}
const user = { id: 'u1', email: 'a@b.c', user_metadata: { name: 'Ann' } }

describe('loadProfile', () => {
  it('returns the profile when it exists, without any recovery call', async () => {
    const sb = fakeSupabase({ selects: [{ data: { id: 'u1' }, error: null }] })
    expect(await loadProfile(sb, user)).toEqual({ status: 'ready', profile: { id: 'u1' } })
    expect(sb.rpc).not.toHaveBeenCalled()
  })
  it('recovers a missing profile through ensure_my_profile', async () => {
    const sb = fakeSupabase({ selects: [{ data: null, error: null }, { data: { id: 'u1' }, error: null }] })
    expect((await loadProfile(sb, user)).status).toBe('ready')
    expect(sb.rpc).toHaveBeenCalledWith('ensure_my_profile')
  })
  it('falls back to inserting the caller\'s OWN row only when the RPC is not deployed', async () => {
    let inserted
    const sb = fakeSupabase({
      selects: [{ data: null, error: null }, { data: { id: 'u1' }, error: null }],
      rpc: () => ({ error: { code: 'PGRST202', message: 'Could not find the function public.ensure_my_profile' } }),
      insert: (row) => { inserted = row; return { error: null } }
    })
    expect((await loadProfile(sb, user)).status).toBe('ready')
    expect(inserted).toEqual({ id: 'u1', email: 'a@b.c', name: 'Ann' })
  })
  it('reports a transient read failure as error (retryable), not missing', async () => {
    const sb = fakeSupabase({ selects: [{ data: null, error: { message: 'Failed to fetch' } }] })
    expect((await loadProfile(sb, user)).status).toBe('error')
  })
  it('reports missing when recovery cannot create it', async () => {
    const sb = fakeSupabase({
      selects: [{ data: null, error: null }],
      rpc: () => ({ error: { code: 'PGRST202', message: 'Could not find the function' } }),
      insert: () => ({ error: { code: '42501', message: 'denied' } })
    })
    expect((await loadProfile(sb, user)).status).toBe('missing')
  })
  it('treats a concurrent insert (unique violation) as success', async () => {
    const sb = fakeSupabase({
      selects: [{ data: null, error: null }, { data: { id: 'u1' }, error: null }],
      rpc: () => ({ error: { code: 'PGRST202', message: 'Could not find the function' } }),
      insert: () => ({ error: { code: '23505', message: 'dup' } })
    })
    expect((await loadProfile(sb, user)).status).toBe('ready')
  })
})
