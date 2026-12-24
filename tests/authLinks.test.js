import { describe, it, expect } from 'vitest'
import { parseAuthHash, hasAuthError } from '../src/lib/authLinks.js'

describe('parseAuthHash', () => {
  it('extracts a session from a confirm / sign-in link', () => {
    expect(parseAuthHash('#access_token=a.b.c&refresh_token=r1&expires_in=3600&token_type=bearer&type=signup'))
      .toEqual({ access_token: 'a.b.c', refresh_token: 'r1' })
    expect(parseAuthHash('#access_token=x&refresh_token=y&type=magiclink')).toEqual({ access_token: 'x', refresh_token: 'y' })
  })
  it('leaves password-recovery links to the reset page', () => {
    expect(parseAuthHash('#access_token=x&refresh_token=y&type=recovery')).toBeNull()
  })
  it('ignores hashes without both tokens', () => {
    expect(parseAuthHash('')).toBeNull()
    expect(parseAuthHash('#access_token=x')).toBeNull()
    expect(parseAuthHash('#section')).toBeNull()
  })
  it('detects expired / invalid link errors', () => {
    expect(hasAuthError('#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired')).toBe(true)
    expect(hasAuthError('#access_token=x')).toBe(false)
  })
})
