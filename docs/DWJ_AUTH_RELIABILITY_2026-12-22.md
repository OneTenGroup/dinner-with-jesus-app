# Auth reliability, admin accuracy, and "Come to the Table" — 2026-12-22

Branch: `claude/auth-reliability`. Status: code and tests complete on the branch; **migration `20261222000001` is not yet applied to production** (no database credentials were available to the engineer who wrote this — see "What still needs a human").

## 1. Findings

### Verified from outside production (no credentials needed)
| Check | Result |
|---|---|
| `flippingtables.ai` → `www.flippingtables.ai` | 308 redirect, working. `/app`, `/app/auth` serve the SPA. |
| Supabase public auth settings | email provider on; `disable_signup:false`; `mailer_autoconfirm:false` (every signup requires email confirmation); no social providers. |
| Minimum password length | **6** (server returned `weak_password: Password should be at least 6 characters` for 5 chars; accepted 6). The UI's advertised rule now matches (`MIN_PASSWORD_LENGTH = 6`). |
| Sign-in error codes | Unconfirmed → `email_not_confirmed`; wrong password / unknown email → `invalid_credentials` (identical for both = no enumeration). |
| Per-address email throttle | Repeating a signup/resend within ~60 s returns `over_email_send_rate_limit` ("only request this after N seconds"). The client resend cooldown is 60 s to match. |
| Signup with a fresh address | HTTP 200, `confirmation_sent_at` set, **no "Database error saving new user"** — so the profile trigger (if any) is not blocking signup, and Supabase accepted the email for sending. This does **not** prove the message reached an inbox. |
| Production deploy | Latest GitHub "Production" deployment is `ebefa6d` (2026-09-15) = `main` before this work. Live HTML was re-published 2026-12-21; the commit behind that redeploy is not visible without Vercel access. |

### Test accounts created (clearly labelled, both unconfirmed)
- `skorbar1+dwj-test-20261222a@gmail.com` (id `8f600334-ba8d-42ee-ad82-c6076dedcb02`, name "DWJ TEST 1222")
- `skorbar1+dwj-test-20261222b@gmail.com` (id `1ee93b97-6281-4a6a-89c7-3a769ed859a1`) — created by accident while probing the password rule (a 6-character password is valid). 
They will count as "pending confirmation". Delete both from Authentication → Users when convenient. Two emails were sent to the owner's own mailbox.

### Root causes found in code
1. Duplicate and unconfirmed users were told "Incorrect email or password" (every sign-in error was collapsed to that). An unconfirmed user who typed the right password was told it was wrong.
2. Signup always showed "check your email", ignored `data.session`, and offered no resend, no email correction, and no support route.
3. `AuthContext` awaited a database query inside `onAuthStateChange` (documented deadlock hazard), ignored profile errors, used `.single()`, and cleared `loading` before the profile loaded. A user with no `profiles` row silently skipped onboarding and entered the app with `profile = null`.
4. Whole app behind signup; auth inputs had no labels, no `autocomplete`, no password toggle, no stated rules.
5. `analytics.js` discarded all events from signed-out users → the funnel was invisible.
6. Admin "Total Users" was the number of `profiles` rows: it missed accounts with no profile, was subject to the API's default row cap, ignored query errors (a failure looked like zero), and computed activity from only the latest 500 events.
7. The profile-creation trigger on `auth.users` exists only in production (created by hand, not in any migration). Not auditable from the repo.

## 2. Changes

| Area | Change |
|---|---|
| `src/lib/authErrors.js` | Classifies network / invalid credentials / unconfirmed / rate-limit / weak password / signup disabled / DB error. Duplicate registration is deliberately classified identical to a new signup (enumeration protection). |
| `src/lib/profileLoader.js` | Loads the caller's own profile; if missing, recovers via `ensure_my_profile()`; if that RPC isn't deployed yet, inserts the caller's **own** row (already allowed by the existing `profiles_insert_own` RLS policy). |
| `src/context/AuthContext.jsx` | Synchronous auth callback; profile fetch deferred (`setTimeout 0`); `authStatus` and `profileStatus` (`idle/loading/ready/missing/error`); stale-result guard keyed on the current user id so logout and account switching can't apply an old user's profile; `resendConfirmation`. |
| `src/pages/AuthPage.jsx` | Labels, `autocomplete`, show/hide password, stated rule, focused `role=alert` errors, resend with 60 s cooldown, "wrong email? go back", support address, session-vs-confirm branching, `?mode=signup`. |
| `src/App.jsx` | Loading and recovery screens for `profileStatus` (no more silent `profile = null`); `/come` route ahead of every auth gate; popstate-driven navigation (works in the iOS webview). |
| `src/pages/ComePage.jsx` + `src/data/comeToTheTable.json` | Public one-verse / one-conversation / one-prayer flow; 7 welcoming dinners taken verbatim from the canonical library, rotating daily; no account, code, install or onboarding; nothing typed or stored. Ends with an invitation to create an account / Dinner Circle. `/table/:code` guest flow untouched. |
| `public/landing.html` | "Come to the table now — free, no sign-up" button; anonymous landing-visit counter. |
| `src/pages/AdminPage.jsx` | Registered / Confirmed / Pending / Missing-profile / Onboarded / Active (7d) / Circles / Completed dinners / New 7-30-90 tiles from server-side counts; paginated account list with unconfirmed / no-profile flags; visible load-error banner (unavailable = "—", never 0); aggregates no longer capped at 500 rows; signup-funnel panel. |
| `supabase/migrations/20261222000001_*.sql` | `ensure_my_profile`, `admin_account_stats`, `admin_list_accounts`, `admin_event_counts`, `admin_daily_active`, `admin_group_member_counts`, `funnel_events` + `log_funnel_event`, `admin_funnel_summary`. All additive, idempotent, `SECURITY DEFINER` with `search_path = ''`; admin functions gated by `is_admin()` and not granted to `anon`. No existing policy, row, or table is altered. |
| Rollback | `supabase/rollback/20261222000001_*_rollback.sql` |
| Verification | `supabase/verification/20261222000001_read_only_reconciliation.sql` (read-only: reconciliation, unconfirmed age buckets, trigger definition, profiles columns, RLS policies). |

**Definitions.** *Completed dinner* = one `prayer_completed` analytics event (the last step of the Table flow). *Active user* = distinct user with any analytics event in the window. *first_dinner* funnel event = first completed prayer in a browser session (anonymous, so it cannot be "first ever").

**Privacy.** Funnel rows hold only: event name (server whitelist), random session id, platform, and a short `[a-z0-9_]` code. The table has no user id, email, or text column, and is not directly readable/writable by anon or authenticated (tests assert this).

## 3. Test results

- `npm test`: **148 passed** (109 pre-existing + 39 new). 
- `tests/authErrors.test.js` (17): error classification, enumeration-safe duplicate handling, password rule, profile recovery paths (own-row only, RPC missing, transient error vs missing, concurrent insert).
- `tests/db/authReliability.test.js` (22, real Postgres via PGlite, migration applied verbatim, roles via `set role`): own-profile-only recovery, idempotency, no-args, no privilege gain, anon denied; stats count auth accounts incl. missing profile; no 500-row ceiling (1,202 events counted exactly); pagination and clamping; admin-only enforcement; funnel whitelist, sanitising, no direct table access, no identity columns; idempotent re-apply; rollback leaves existing tables intact.
- Real Chrome (headless) against the production build: `/come` renders step 1; `/app` renders labelled, autocomplete-annotated sign-in; `/app?mode=signup` renders sign-up.
- Production probes: see §1.

## 4. Not yet verified / remaining concerns

1. **Email delivery.** Supabase accepted the confirmation email, but whether it reaches inboxes (custom SMTP? SPF/DKIM? default shared sender rate cap of a few emails/hour) needs the dashboard: Authentication → Emails → SMTP, and Logs → Auth. If the project is on the built-in sender, it is limited to a very small hourly volume project-wide, which alone could explain failed registrations at any real volume. Custom SMTP through a provider's free tier costs nothing, but should only be set up after confirming this is the cause.
2. **Redirect allow-list / Site URL** (dashboard-only): must contain `https://www.flippingtables.ai/**`, `https://flippingtables.ai/**`, and the `/reset-password` paths. The iOS app sends non-www links; non-www 308-redirects to www.
3. **Profile trigger definition** (verification query C/D/E).
4. **Which iOS/Android builds are distributed** (App Store Connect / Play Console). The landing page's "Open on iPhone" button points to the web app, not a store listing.
5. The account-switch/logout race is covered by a stale-result guard and unit-tested loader, but the React context itself has no automated test (no jsdom/testing library in the repo). Manual test script below.
6. Live duplicate-signup behaviour: re-registering an **unconfirmed** address returns the same user (identities populated) and **re-sends the confirmation email** (`confirmation_sent_at` advanced) — so re-signup is itself a resend path, and the UI shows the same "check your email" screen either way. The `identities: []` case applies to already-**confirmed** addresses (no email sent); that branch is covered by mock tests only, since confirming an account needs the mailbox. Total emails sent to the owner's mailbox during testing: 3.

## 5. Manual acceptance checklist
- New email → "Check your email"; resend disabled 60 s then works; "wrong email" returns to the form with name preserved.
- Same email again → identical screen (no hint that it exists).
- Unconfirmed login → "isn't confirmed" with resend; wrong password → "Incorrect email or password".
- Airplane mode on submit → connection message, button re-enabled.
- Sign in as A, sign out, sign in as B quickly → B never sees A's name (Settings).
- Delete a `profiles` row for a test user → recovery succeeds (or "finishing setting up" screen with Try again).
- `/come` on iPhone Safari, Android Chrome, in-app browsers (Messages, WhatsApp), iOS app; completes with no account.
- `/table/<code>` guest link still works.
- Admin: tiles match `…_read_only_reconciliation.sql` section A.

## 6. Rollback
- Frontend: `git revert` the merge commit, or promote Vercel deployment `ebefa6d`.
- Database: run the rollback SQL (drops only the objects this migration created). Existing users, profiles, circles, journals and the 354-dinner library are never touched.
