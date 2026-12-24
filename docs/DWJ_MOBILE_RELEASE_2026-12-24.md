# Mobile release and compliance — 2026-12-24

Status in one line: **code, policies and store text are prepared; no build has been made or submitted**, because building and submitting need account-owner credentials this environment does not have (details in §7). Nothing here is "submitted" or "approved."

## 1. Release strategy per platform

| | iOS | Android |
|---|---|---|
| Architecture | Capacitor app that **bundles** the web build (`webDir: dist`) | Trusted Web Activity that **loads https://www.flippingtables.ai/app live** |
| Gets the guest-first experience (Open the Table, PRs #1–#3)? | **No** — the installed binary contains the *old* web build. Needs a new build + review. | **Yes, already**, automatically, as soon as the web deploy shipped. |
| New binary needed? | **Yes** → version **1.1 (build 3)** (`ios/App/App.xcodeproj`, was 1.0 (2)). | **No.** A new AAB is only required for TWA/Play-policy reasons, and none apply: target/compile SDK are 36 (current requirement), the digital-asset-links file is live and valid, and no manifest change is needed. Do **not** build one unnecessarily. Latest local bundle is `release/app-release-v3.aab` (versionCode 3, versionName 1.0.2.0); whether v3 is the published one must be read from Play Console. |
| Needs store-side updates | Yes (listing text, privacy label, review notes) | Yes (Data safety, listing text, deletion URL) — no new binary |

Published version numbers could not be read (no App Store Connect / Play Console access). Build number 3 is chosen because the repo's last known upload was build 2; if App Store Connect already holds a build 3, the upload is rejected as a duplicate and the number just needs raising (Codemagic's auto-increment step is opt-in via `APP_STORE_APPLE_ID`).

## 2. Defects found and fixed in this change

1. **Email links never opened the iOS app (real bug).** Auth emails used `https://flippingtables.ai` (bare domain). The app's associated domain is `www.flippingtables.ai` only, Apple does not follow redirects when fetching the association file, and the bare domain 308-redirects to www — so tapping a confirmation or sign-in-link email opened Safari, leaving the person signed in on Safari but not in the app. Fixed: native auth redirects now use `https://www.flippingtables.ai/app` (covered by the association's `/app*` path).
2. **Session was never established from a Universal Link inside the app.** `supabase-js` reads URL-hash tokens only when the page loads; in the bundled app the page is already running when the link arrives. `App.jsx` now parses the tokens (`src/lib/authLinks.js`, tested) and calls `setSession`, then moves to `/app`. Password-recovery links keep using their own route.
3. **Privacy policy was inaccurate in both directions.** It omitted guest analytics, on-device storage, sync of saved dinners, magic-link emails and Google Fonts; claimed in-app notifications and journal export that do not exist; and said deletion by email "is not instant, up to 30 days" while also saying in-app deletion is immediate. Rewritten to match actual behavior (`public/privacy-policy.html`, dated December 24, 2026).
4. **Google's external account-deletion resource** (`/delete-account`) now leads with immediate self-service deletion, keeps an email path for people who cannot sign in (≤30 days), and states exactly what is and is not deleted.
5. **Deletion completeness:** `delete_own_account()` cascades through profiles/notes/history/synced state, but `public.analytics` rows (carrying `user_id`) are not guaranteed to be covered. Migration `20261224000002` adds an AFTER DELETE trigger on `profiles` that removes them (additive, idempotent, rollback + tests included). The policy's "usage events linked to your account" statement depends on it.
6. **Accessibility:** pinch-zoom re-enabled, 16px inputs, ≥44px targets, "Delete my account" control enlarged (was 12px at 60% opacity — hard to find, which App Review looks for).
7. `delete-account` and `privacy-policy` were already linked from the listing; the app lists them under Settings.

## 3. Policy review (Apple App Review Guidelines, Google Play policies) — against this app

Reviewed from the repo and live site. I had no live access to the current policy text, so verify the items marked ⚑ against the policy pages at submission time.

| Requirement | Result |
|---|---|
| Apple 5.1.1(v) / Play: account deletion in-app + web resource | **Pass** in-app (Settings → Delete my account → confirm; function deletes only the caller). Web resource now accurate. Deletion trigger migration pending (§2.5). |
| Apple 5.1.1(iv) / minimum functionality: don't force account for non-account features | **Pass, strengthened.** All 354 dinners, search, topics, tonight's dinner, guest Circle table need no account. |
| Sign in with Apple (4.8) | **Not triggered:** the app offers only its own email/password and email-link login, no third-party/social login. Adding Google would trigger 4.8 (must also offer Apple or an equivalent privacy-preserving login) — another reason to keep Google deferred. |
| Privacy policy URL + accuracy | **Fixed** (§2.3). |
| Apple privacy "nutrition label" | Answers in §5. ⚑ |
| Apple privacy manifest (required-reason APIs) | App code uses none directly; Capacitor ships its own manifests with its packages. Not hand-editing the Xcode project (cannot validate on this machine). If the upload warns (ITMS-91053), add `PrivacyInfo.xcprivacy` in Xcode. |
| Google Data safety | Answers in §5. ⚑ |
| Google target API / 64-bit / signing | targetSdk/compileSdk 36; TWA has no native code. ⚑ confirm current deadline in Play Console. |
| Age ratings | §6 |
| Family/children's policies | Accounts are 13+; app not directed at children (policy §7). Choose **not** "designed for children / Families program" in both stores. ⚑ |
| UGC (Apple 1.2) | Journals are private; the family journal is visible only to members of a closed, invitation-only Circle; no public feed, no stranger-to-stranger messaging. Residual risk: a reviewer may still ask for a report/block mechanism. A contact/feedback link exists (Settings → feedback mailto). If asked, add in-app "Report a concern" and member removal (owner can already remove members). |
| Data collection minimization / no ad trackers | **Pass.** No ad SDKs, no cross-app tracking, no third-party analytics SDK. Anonymous events are first-party. |
| Accessibility | Labels, autocomplete, focus-visible, zoom, contrast checked on public + auth screens. Not yet audited with VoiceOver/TalkBack. |
| Email link / deep-link handling | Fixed (§2.1–2.2); needs on-device confirmation (§4). |

## 4. Testing

**Done (this environment):** 189 automated tests (auth error handling, profile recovery, guest library integrity, recommendations, auth-link parsing, and real-Postgres tests for every migration + rollback incl. deletion cleanup). Production build; headless Chrome at phone width for welcome, tonight's dinner, explore, join, guest table, auth forms. Live probes of production auth (signup, unconfirmed login, password policy, rate limits).

**Not done — no devices, no Mac/Xcode/simulator, no Android emulator image installed, no store consoles:**
fresh install and upgrade-over-published-version, TWA full-screen behavior, Universal Link / App Link opening from Mail/Gmail/Messages/WhatsApp, VoiceOver/TalkBack, keyboard overlap, offline/airplane recovery on device, in-app account deletion on a real device, signed-in Circle and prayer rotation on device. These remain required before or during TestFlight/internal-testing and should not be marked passed.

**Test script for the human or tester running TestFlight / Play internal testing:**
1. Fresh install → welcome doors appear; Begin Tonight's Dinner completes in ≤4 taps with no account.
2. Explore: search "forgive", filter a topic, open a dinner, save it, reopen app → saved + "read" marks remain.
3. Airplane mode on Explore/Come → friendly retry, no blank screen.
4. Create account (password) → confirmation email → tap link **from Mail**: iOS must open the app and be signed in; Android opens the TWA/Chrome signed in.
5. Sign out → "Email me a sign-in link" → tap link on same phone → signed in.
6. Reset password link → reset screen → new password works.
7. Sign out, sign in as a second account → no first-account name/journals visible.
8. Settings → Delete my account on a **disposable** account → signed out; sign-in fails; (DB check) no profile, notes, devotional state, or analytics rows remain.
9. Join a Circle by invite code as guest → sees name + tonight's dinner only.
10. Member: Circle prayer rotation, journals unchanged from the previous version.
11. Upgrade test: install the currently published build first, then install the new one over it; session persists.

## 5. Store declarations (copy/paste)

**Apple — App Privacy ("nutrition label").** Tracking: **No.**
Data linked to the user (all purpose = App Functionality; Analytics for the last): Contact Info → **Name, Email Address**; User Content → **Other User Content** (journal entries); Identifiers → **User ID**; Usage Data → **Product Interaction** (feature usage while signed in; Analytics).
Data not linked to the user: Usage Data → **Product Interaction** (anonymous guest events: dinner started/completed, topic opened, returning; random per-session id, regenerated each session; Analytics).
Not collected: location, contacts, photos, health, financial info, browsing history, search history (search text stays on-device), diagnostics, advertising data.

**Google Play — Data safety.**
Collected: Personal info → **Name**, **Email address** (account management, app functionality; optional — only if the user creates an account). App activity → **App interactions** (analytics, app functionality). Other user-generated content → **journal entries** (app functionality; optional).
Shared with third parties: **No** (Supabase, Vercel and Resend act as service providers). Data encrypted in transit: **Yes.** Users can request deletion: **Yes** — in-app (Settings → Delete my account) and web: `https://www.flippingtables.ai/delete-account`.
Not collected: location, contacts, financial, health, photos/videos/audio, device or advertising IDs.

**Age rating.** Answer the questionnaires truthfully: no violence, sexual content, profanity, gambling, horror, drugs, or unrestricted web access; religious content only. User-to-user sharing is limited to invited family Circles (answer accordingly). Expected result: Apple 4+ (may land higher if the UGC/sharing question moves it); Google IARC "Everyone" (or Teen if sharing pushes it). Do not select Made for Kids / Families.

**Apple review notes (paste):** "No account is required for any devotional content: open the app and tap Begin Tonight's Dinner or Explore All Devotionals. Accounts are optional and only for private journals, sync, and creating a Dinner Circle. Account deletion: Settings → Delete my account. Demo account for the account-dependent features: [create and enter demo email/password — requires owner approval]. Email sign-in links open via Universal Links on www.flippingtables.ai."

**Release notes (What's New, both stores):** "There's always a place for you at His table. Tonight's dinner now opens instantly — no account needed. Browse and search all 354 devotionals by topic, save favorites on your device, join a Dinner Circle with a code, or sign in with an email link instead of a password. Accounts are optional and only for private journals and syncing across devices."

**Listing text (replace the old "What's inside"):** Keep the existing description but replace its first paragraph with: "Open the app and sit down to tonight's dinner — one verse, one conversation, one prayer. No account, no sign-up, always free. Browse all 354 devotionals by topic, search by word or feeling, and save your favorites on your device. When you want a private journal, sync across devices, or a Dinner Circle for your family, create a free account — entirely optional."

## 6. Blockers and who clears them

| Blocker | Needed from | Notes |
|---|---|---|
| Apply migration `20261224000002_delete_analytics_with_account.sql` (and run verification) | ChatGPT via SQL editor | Policy text promising analytics deletion should go live only after this. |
| Build iOS 1.1 (3) | Codemagic (uses existing `apple_credentials_bundle`) — trigger the `dwj-ios-release` workflow on `main` after merge | Publishes to TestFlight only (`submit_to_app_store: false`). I cannot trigger Codemagic or sign builds from here. |
| App Store Connect: attach build, paste listing/privacy/review notes, submit | Account holder | No API access from here. |
| Play Console: update Data safety, deletion URL, listing text; no AAB needed | Account holder | |
| Demo account for reviewers | Owner approval | Previous test accounts were deleted and must not be recreated without approval. |
| On-device test matrix (§4) | Someone with an iPhone/Android | |
| Confirm Supabase redirect allow-list contains `https://www.flippingtables.ai/app` | ChatGPT / owner | If it only has bare-domain paths, auth emails silently fall back to the Site URL (works on web; won't open the app). |

## 7. Costs
$0. No paid services, subscriptions, certificates or credits were used or required.
