# Open the Table initiative — 2026-12-24

Principle: devotional content never requires an account. Accounts add sync, private journals, history, and Circle creation.

## What shipped (branch `claude/open-the-table`)

**Guest-first entry.** Signed-out visitors at `/app` and on the landing page see three doors — *Begin Tonight's Dinner* (`/come`), *Explore All Devotionals* (`/explore`), *Join a Dinner Circle* (`/join`) — with a quiet *Sign in* link. "There's always a place for you at His table." / "Always free. No account needed."

**All 354 published devotionals are public** (`src/data/library.json`, generated verbatim from `data/dwj_354_canonical_library.json` by `scripts/build-public-library.mjs`; a test asserts word-for-word equality and that no private/admin fields are present). Bundled as a lazy chunk (≈150 KB gzipped) rather than served through a database policy, so there is nothing to enumerate or misconfigure, and it works offline once cached. Search (verse, words, feelings) and filter by 33 topics. Each dinner: Scripture → context → conversation (with optional "Go deeper" levels 2–3) → prayer → amen. No sign-up prompt appears before the prayer is finished; afterwards there is a single optional sentence.

**Tonight's dinner** is deterministic by the visitor's local date (same dinner for everyone, walks the entire library before repeating).

**Guest state is local.** Favorites, "read" marks, and visit dates live in localStorage as dinner ids only (never prayer/conversation text).

**Join a Circle without an account.** `/join` takes the 6-character code to the existing `/table/:code` guest view, which returns only the Circle name and tonight's devotional (no members, owner, journals). Existing invitation links are unchanged.

**Authentication.** Added passwordless "Email me a sign-in link" (works for new and existing addresses, enumeration-safe, uses the existing Resend SMTP, so no cost). Email/password unchanged. Email verification is not weakened: private features still require a confirmed account.

**Bug fixed: confirmation links landed on the marketing page.** Supabase redirects confirmations to the site root, which is `landing.html`; it couldn't use the session in the URL hash, so confirmed users saw a brochure and many never signed in (9 never-signed-in accounts). The landing page now forwards auth-redirect arrivals to `/app` with the hash intact. This also repairs links in emails already sent.

**Admin dashboard.** New *Ministry Engagement* panel, clearly labelled **estimated** (anonymous sessions) versus **exact** (account counts): guest sessions, guest dinners started/completed, returning guests, guest→account conversion, most-opened topics, registration/sign-in failures by code, member dinners started/completed, active Circles (14 days).

## Migration 20261224000001 (additive, idempotent, not applied by this branch)
`supabase/migrations/20261224000001_guest_engagement_and_sync.sql` (+ rollback):
- widens the anonymous-funnel whitelist (guest dinner/topic/explore/join/magic-link events);
- `user_devotional_state` + `merge_my_devotional_state()`: optional account sync of favorite/completed **dinner ids only**, union merge (idempotent, no duplicates), own row only, uuid-validated, capped;
- `admin_engagement_summary()` (is_admin-gated aggregates).

Until it is applied: the public experience, magic-link sign-in and everything else work; guest analytics events are silently ignored; account sync is a no-op; the admin panel shows "Unavailable — not zero".

## Not done, and exactly why
- **Google sign-in:** needs an OAuth client ID and secret created in Google Cloud Console and pasted into Supabase → Authentication → Providers → Google. Free, but only the account owner can create the credentials.
- **Apple sign-in:** needs an Apple Developer Services ID, key and team configuration; skipped (no verified membership/credentials available to this session).
- **Guests *participating* in a Circle (not just viewing tonight's table):** shared-session writes (prayer rotation, absent marking) are authenticated-member operations by design. Opening them to anonymous callers would weaken Circle security, so guests currently join as viewers. A safe design (signed, expiring guest tokens bound to one Circle) is possible but is a larger security change that should be reviewed first.
- **iOS/Android builds:** both bundle or wrap the web app (iOS Capacitor bundle; Android TWA loads flippingtables.ai). Android picks up this release automatically. The iOS app embeds the web build, so it needs a new build and App Store submission to show the new entry screen; no cost beyond the existing developer membership, but submission is a manual step.
- **Per-user "personalized recommendations":** not built.

## Tests
- Unit: library integrity and verbatim match, tonight's-dinner determinism and full-cycle, search/filter, topic slugs, guest store (corruption, blocked storage, union merge).
- Real Postgres (PGlite): widened whitelist and rejection of free text; sync function (union, idempotent, uuid-only, capped, own-row, anon denied, direct table denied); engagement aggregates; admin-only; idempotent migration; rollback.
- Total 176 passing (was 148).
