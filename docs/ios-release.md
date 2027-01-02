# iOS release

**The normal way is Xcode Cloud, from the Windows PC. No Mac is needed** (used for 1.3.1 and 1.4.0, builds 27 to 31, Dec 2026).
The cloud Mac steps further down are the backup.

## Xcode Cloud (normal way)

App Store Connect → Xcode Cloud → workflow **TestFlight** archives the tagged commit and uploads it whenever a tag
starting with `testflight-` is pushed (setup script: `client/ios/App/ci_scripts/ci_post_clone.sh`).

1. Raise `MARKETING_VERSION` (new version only) and `CURRENT_PROJECT_VERSION` in
   `client/ios/App/App.xcodeproj/project.pbxproj`, in both Debug and Release, and set the same version in
   `client/package.json` and `client/package-lock.json` (shown in the app; a test checks they match). Commit and push to `main`.
2. Push an annotated tag on that commit, named `testflight-<version>-<build>`:
   ```sh
   git tag -a testflight-1.4.1-32 -m "iOS 1.4.1 (32)"
   git push origin testflight-1.4.1-32
   ```
3. Within about 2 minutes the commit should show a check named `App | TestFlight | Archive - iOS`:
   ```sh
   gh api repos/arkitechSystems/RepLab/commits/<sha>/check-runs --jq '.check_runs[] | "\(.name) \(.status) \(.conclusion)"'
   ```
   If it doesn't, Xcode Cloud missed the tag: push a second one with a `b` on the end (`testflight-1.4.1-32b`).
4. Check the build number in TestFlight. Xcode Cloud numbers builds from its own counter (App Store Connect →
   Xcode Cloud → Settings → Build Number), not from `CURRENT_PROJECT_VERSION`; keep the two the same.
5. Do the App Store Connect steps at the end of this page.

Never release builds 29 or 30: they contain the open Community.

**Before submitting, open the build on the newest iOS, and on an older one.** 1.4.0 (31) closed at launch on iOS 27:
apps built with Xcode 27 need the scene setup (`UIApplicationSceneManifest` in `Info.plist` plus `SceneDelegate.swift`),
added in 1.4.1 (32). Sentry doesn't see crashes this early.

Still open: `Package.resolved` isn't in the repo, so the setup script creates it during each build. Better: commit
the copy the build log prints to `client/ios/App/App.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/`, and again
whenever a native plugin changes.

Error reports and analytics keys come from `client/.env.production`, so every build has them.

# Backup: build on the cloud Mac (Terminal only)

How to build and upload without clicking through Xcode, written so a Claude Code session running **on the
cloud Mac** can do the whole thing. The App Store Connect web steps are done separately in Chrome from the Windows PC.

## Facts

- Bundle ID `com.replab.fitness`, Apple Team ID `BMPD2FUVGY`, signing is Automatic.
- Capacitor project with Swift Package Manager: open/build `client/ios/App/App.xcodeproj`
  (there is **no** `.xcworkspace`).
- Version and build numbers live in the repo now: `MARKETING_VERSION` / `CURRENT_PROJECT_VERSION` in
  `client/ios/App/App.xcodeproj/project.pbxproj` (both Debug and Release). Every upload needs a build
  number higher than the last one App Store Connect has seen.
- Export settings: `client/ios/ExportOptions.plist` (`destination=upload` → uploads straight to App Store Connect).
- The upload uses the Apple account signed in to Xcode (Xcode → Settings → Accounts). If it isn't signed in,
  ask Will to sign in there — never type his Apple password yourself.
- Run `npx cap sync ios` **only on the Mac**. On Windows it writes backslash paths into Package.swift and the app crashes.

## Steps (run from the repo root on the Mac)

1. Throw away the files Xcode and npm rewrite on their own, then pull:
   ```sh
   git checkout -- client/ios/App/App.xcodeproj/project.pbxproj client/package-lock.json
   git pull origin main
   ```
2. Check the version numbers are the ones you want to ship:
   ```sh
   grep -E "MARKETING_VERSION|CURRENT_PROJECT_VERSION" client/ios/App/App.xcodeproj/project.pbxproj
   ```
3. Build the web app and copy it into the iOS project. `npm run build` is required — `cap sync` only
   copies the existing `dist/`, so skipping it silently ships old code.
   ```sh
   cd client
   npm install
   npm run build
   npx cap sync ios
   ```
4. Archive (still in `client/`):
   ```sh
   xcodebuild archive \
     -project ios/App/App.xcodeproj \
     -scheme App \
     -configuration Release \
     -destination "generic/platform=iOS" \
     -archivePath ios/App/build/RepLab.xcarchive \
     DEVELOPMENT_TEAM=BMPD2FUVGY \
     -allowProvisioningUpdates
   ```
   Look for `** ARCHIVE SUCCEEDED **`. If `-scheme App` is not found, run
   `xcodebuild -list -project ios/App/App.xcodeproj` and use the scheme it lists.
5. Export and upload:
   ```sh
   xcodebuild -exportArchive \
     -archivePath ios/App/build/RepLab.xcarchive \
     -exportOptionsPlist ios/ExportOptions.plist \
     -exportPath ios/App/build/export \
     -allowProvisioningUpdates
   ```
   Look for `** EXPORT SUCCEEDED **` and an "Upload succeeded" line.
6. Keep the archive so crash reports from this build can be symbolicated later:
   ```sh
   open ios/App/build/RepLab.xcarchive
   ```
   This adds it to Xcode's Organizer. Don't delete archives of shipped builds.
7. Tell Will the version and build number that went up. The build shows in App Store Connect after
   10–30 minutes of processing.

## Common errors

| Error | Meaning / fix |
|---|---|
| `You don't have the required contracts to perform an operation` | An Apple agreement needs accepting in App Store Connect → Business. Will has to accept it. |
| `No Accounts` / `No signing certificate` | Xcode isn't signed in to the Apple account. Will signs in via Xcode → Settings → Accounts. |
| `The bundle version must be higher than the previously uploaded version` | Raise `CURRENT_PROJECT_VERSION` (both places), commit, push, rebuild. |
| `git pull` refuses because of local changes to `project.pbxproj` | Expected — Xcode rewrites it. Run step 1's `git checkout --` line. |

## After the upload (Windows side, in Chrome)

App Store Connect → RepLab → the new version → pick the build → What's New → submit for review.
Subtitle is **Fitness Training App** (RepLab is described as a fitness app, never "Strength & Hypertrophy").
