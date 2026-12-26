# iOS 1.1 build 4 launch crash -- investigation and build 5 (2026-12-26)

Status: **fix prepared, NOT built, NOT uploaded, NOT device-tested.** Nothing below claims a device test passed.

## What was and was not available
- Apple's rejection text and crash log: not read (App Store Connect is not signed in here; credentials are never entered by Claude).
- Codemagic build log for build 4: not read (not signed in). So the Xcode version used for build 4 is **inferred**, not read from a log.
- No Mac, simulator, or iPhone in this environment.

## Diff of build 4 vs the approved 1.0 (build 2) on the native side
Version numbers only, plus a re-saved AppIcon file. Same Info.plist, AppDelegate, storyboard, entitlements, Capacitor 8.4.2 packages (locked), same capacitor.config. No server.url in the shipped config (the dev config is a separate file). Auth/deep-link changes are JavaScript only (App.jsx `appUrlOpen` listener, `authLinks.js`); a JS exception cannot crash the native process, and the 5-second `appReady` timeout hides the splash regardless.
The one thing that changed underneath the unchanged native code is the **toolchain**: `codemagic.yaml` used `xcode: latest`.

## Root cause (most likely; confirm with Apple's crash log / Codemagic log)
- Codemagic's "latest" is now Xcode 27.x (27.2 default, 27.3 edge) = iOS 27 SDK.
- Apple: from the iOS 27 SDK, apps must adopt the UIScene lifecycle or they fail to launch (Xcode 26 only warned). Apps built with older SDKs keep working.
- This app has no `UIApplicationSceneManifest` and no SceneDelegate (UIApplicationMain + AppDelegate window); Capacitor 8.4.2 has no scene support (Capacitor 8.5 adds it; its release notes say it only matters for Xcode 27 builds).
- So a build 4 made with Xcode 27 would crash at launch on an iOS 27 reviewer device, exactly as reported, while build 2 (older toolchain) launched.

## Fix in this change
1. `codemagic.yaml`: `xcode: 26.6` (pinned; iOS 26 SDK; same launch path as the approved build). Comment explains why.
2. New guard step: fails the build in seconds if the SDK is iOS 27+ and Info.plist has no scene manifest, so this cannot silently recur.
3. `CURRENT_PROJECT_VERSION` 3 -> 5 (1.1 build 5). If App Store Connect already has a build 5, raise it (or set `APP_STORE_APPLE_ID` in Codemagic to enable the existing auto-increment).
Guest access, the security fixes, and all web code are untouched.

## Follow-up (not in this change)
Before ever moving to Xcode 27: upgrade Capacitor to 8.5, add SceneDelegate + `UIApplicationSceneManifest`, test cold/warm Universal Links and pause/resume on a real iPhone. Apple will eventually require newer SDKs; Xcode 26 uploads are accepted until Apple raises the minimum (check App Store Connect upload requirements).

## Build + verify checklist (needs the owner: Codemagic and a physical iPhone)
1. Merge this PR. Codemagic -> dwj-ios-release on main -> Start new build (manual; no automatic trigger is configured). Confirm in the log: `Xcode 26.6`, `iphoneos SDK: 26.x`, guard step passes, build number 5, upload to TestFlight succeeds. Uses the existing Mac M2 allocation (personal accounts now get 250 M2 minutes/month); no paid machine.
2. Install build 5 from TestFlight on a physical iPhone, ideally on iOS 27 (the version Apple's reviewer likely used) and an older iOS. Cold-launch 3 times, then: welcome screen, Begin Tonight's Dinner to completion, Explore + search, background/foreground, airplane-mode launch, sign-in link from Mail (Universal Link), in-app Delete account on a disposable account.
3. Only then resubmit build 5 in App Store Connect.
