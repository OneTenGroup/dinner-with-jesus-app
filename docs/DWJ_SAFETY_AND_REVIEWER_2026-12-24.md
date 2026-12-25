# Circle safety, reviewer account, compliance recheck -- 2026-12-24

## Reviewer account
* The Play Console reviewer login was **steve@onetengroup.ai**, which is the *only* admin (`is_admin()` is a single-UUID check). Reviewers therefore had admin access.
* Replaced with a dedicated **non-admin** demo account (`reviewer@flippingtables.ai`), created confirmed, with a "Demo Table" Circle owned by it and one sample private note + one sample shared note. Verified against live auth: sign-in works, `is_admin()` = false, it can read only its own profile.
* The password was generated in the database, copied browser-to-browser through the clipboard and never printed; it lives only in Play Console's sign-in details (and as a hash in Supabase). Rotate by setting a new password for that user in Supabase Auth and updating Play Console.
* The owner's personal credentials are no longer in Play Console. (Change was sent for review with the app-access instructions.)

## Circle safety (migration 20261225000001 -- NOT yet applied to production)
Report a shared note or member; block a member (their shared notes disappear for the blocker, enforced by RLS); owners can delete any shared note (removing members already existed); admin "reports" tab with Dismiss / Delete note / Remove from Circle. Reports hold a snapshot of the reported shared note only -- private journals are never read -- and the snapshot is scrubbed if the author deletes their account.

Policy gaps closed by the same migration (found in live `pg_policies`):
1. `Users can create notes` let anyone insert a note into **any** Circle's shared journal.
2. `notes_insert_family_id_scoped` did not check `user_id`, so a signed-in person could write into **another person's private journal** or forge a shared note under another member's name.
3. `notes_delete_family_member` let **any member delete any shared note**.
4. `Users can update own notes` had no `WITH CHECK`, so a note could be re-pointed at another Circle.

Tests: `tests/db/circleSafety.test.js` (19, RLS enforced under a real `authenticated` role, includes idempotence and rollback). Full suite: 208 passing. Rollback: `supabase/rollback/20261225000001_circle_safety_rollback.sql`.

The front end degrades gracefully if the migration is missing (a friendly "being set up" message). **Apply the migration before or with the merge.**

## Live checks performed (production, 2026-12-24)
Demo sign-in; admin flag false; anonymous cannot read profiles/notes/groups/analytics/funnel/synced state; bad invite code returns nothing; demo cannot call admin functions; anonymous cannot call `delete_own_account`; **account deletion on a disposable account** removed the auth user, identity, profile and notes (0 rows left) and sign-in then failed.

## Not verified
Physical-device behaviour (TWA, App Links, TalkBack, in-app deletion tap path); the new report/block UI against production (needs the migration); origin of store images/video (no provenance metadata in any file).

## Update 2026-12-25: shipped
- Migration 20261225000001 (hardened) applied to production; PR #5 merged (1a84315) and deployed.
- Live checks (self-rolling-back transaction against production RLS): outsiders see/insert nothing; members cannot delete others' notes, cannot read private journals; report + block work; owner deletes member notes; non-admin cannot resolve; admin delete_content works, double-resolve blocked, deleting the author scrubs the report. No rows persisted.
- Google Play: five approved changes published 2026-12-25 (corrected rating Teen/14/USK12/PEGI3). Updated rating (block/report = Yes) sent for review.
- Owner's app password rotated (random, unknown); sign in with "Email me a sign-in link" or reset. Demo reviewer unchanged.
