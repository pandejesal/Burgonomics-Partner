# Native release inputs

Set these GitHub Actions secrets separately in each repository (never commit values):
- MOBILE_PRODUCTION_ENV: JSON object of public VITE_* string values; VITE_APP_ENV=production, all six Firebase web configuration values, and the real HTTPS API base. Customer uses VITE_API_BASE_URL and VITE_PAYMENTS_API_BASE_URL plus VITE_RAZORPAY_KEY_ID=rzp_live_...; partner uses VITE_API_BASE. Include deliberate feature values such as VITE_INHOUSE_RIDERS_ENABLED; VITE_FCM_ENABLED and VITE_PUSH_ENABLED are legacy no-code values (no src consumer reads them; native push is driven by @capacitor/push-notifications). Values are bundled publicly, not server credentials.
- GOOGLE_SERVICES_JSON_BASE64: matching Android Firebase config, base64 encoded.
- GOOGLE_SERVICE_INFO_PLIST_BASE64: matching registered Apple Firebase config, base64 encoded.
- RELEASE_KEYSTORE_BASE64, RELEASE_STORE_PASSWORD, RELEASE_KEY_PASSWORD, RELEASE_KEY_ALIAS: Android upload signing inputs.
- RELEASE_CERT_SHA256: the SHA-256 of the upload certificate as 64 hex characters. Normalised before comparison (`scripts/verify-release-cert.sh` strips every non-hex character and lowercases), so `AB:CD:...` with colons or uppercase is accepted as long as 64 hex digits remain. Hard-required, not optional: `scripts/verify-release-cert.sh` exits 1 without it and `ci.yml`'s `Fail closed if release secrets missing` step names it before the signed build, so a missing pin fails immediately instead of after signing. `android/app/build.gradle` also compares it against the signing keystore. Rotate it with the keystore and `public/.well-known/assetlinks.json` (see the fingerprint pin below).

Preparation fails with the missing key name, never its value. Ignored generated files are .env.production (public VITE_* values, written for the build; a developer's .env is never overwritten), android/app/google-services.json and ios/App/App/GoogleService-Info.plist. Apple registrations/APNs keys must be configured by the account owner.

## Staging-demo lanes (manual, non-production)

The two manual `staging_demo` lanes (`ios-build.yml` simulator smoke and
`ios-unsigned-ipa.yml` unsigned device IPA) run `scripts/prepare-demo-simulator.mjs`,
which throws on the missing name before anything is generated. Both secrets are
hard-required by these lanes and are not production credentials:

- MOBILE_STAGING_ENV: JSON object of public VITE_* string values for the
  staging-shaped demo. `scripts/prepare-demo-simulator.mjs` refuses anything
  whose VITE_APP_ENV is not exactly `staging` or whose
  VITE_FIREBASE_PROJECT_ID is not `burgonomics-7faa8` (the designated staging
  project), and it also requires the six Firebase web values and
  VITE_API_BASE_URL. The payment key must be a test key (`rzp_test_...`); a
  `rzp_live_` value, an enabled MOCK flag or any key/value outside the VITE_*
  string form fails the lane before the build.
- STAGING_GOOGLE_SERVICE_INFO_PLIST_BASE64: base64 of the matching iOS
  GoogleService-Info.plist for the same staging project, partner bundle id and
  GCM sender id. A production plist substituted here mismatches and fails.

Outcome: a demo build for a simulator or sideload artifact, never a staging
deployment. Push is not tested by these lanes: the fixture still writes the
legacy `VITE_PUSH_ENABLED=false` / `VITE_FCM_ENABLED=false` values for
compatibility, but no source reads them, so they force nothing off. Push
registration is driven by the native platform, and APNs delivery needs a
physical device and real credentials; the simulator smoke evidence records
`push=not-tested`, and neither lane archives, signs or submits anything.

## Apple distribution secrets

ASC_API_KEY_BASE64 (base64 .p8), ASC_KEY_ID, ASC_ISSUER_ID, APPLE_TEAM_ID, IOS_CERTIFICATE_BASE64 (base64 distribution .p12), IOS_CERTIFICATE_PASSWORD, IOS_PROFILE_BASE64 (base64 App Store profile with exact bundle and production push). All seven are hard-required by the `ios-distribution.yml` release lane: its `Require signing material` step fails closed naming every missing key, and the archive step supplies `IOS_DISTRIBUTION_OPT_IN=true`. Partial configuration fails with the missing names. `scripts/archive_ios.py` can still produce an unsigned archive, but only on a direct local run with neither opt-in nor signing material; the workflow can never take that path. All present enables signed archive and IPA export only, never automatic upload. Temporary keychain/private files/profile are cleaned in finally.

## Apple web association
Set build environment TEAM_ID to the real Apple application-identifier prefix. Native CI maps APPLE_TEAM_ID secret to TEAM_ID. Every npm production/mobile build generates AASA; unset omits it, invalid fails and removes stale output. Host generated JSON without redirects; merge both app entries when sharing a host. No placeholder document is committed.

## App Links / Universal Links release gates

Claimed hosts, identical on both platforms and pinned by
`tests/partner-native-config.pins.test.ts`: `burgonomics.com`,
`partner.burgonomics.com`, `burgonomics.netlify.app`.

- Android `autoVerify` passes only when `https://<host>/.well-known/assetlinks.json`
  is served without redirects and lists `com.burgonomics.partner` with the
  fingerprint of the certificate that actually shipped. A new keystore means
  updating that file before publishing; a mismatch leaves the link in the
  browser (no crash, no visible error), so verify per release.
- Certificate fingerprint pin (2026-12-17, R4-F5): the partner fingerprint in
  `public/.well-known/assetlinks.json` is pinned as
  `EXPECTED_PARTNER_SHIPPING_CERT_SHA256` in
  `tests/partner-native-config.pins.test.ts`. That constant, the published JSON
  and the `RELEASE_CERT_SHA256` secret are one release unit: the secret is the
  upload certificate `scripts/verify-release-cert.sh` and
  `android/app/build.gradle` check, and the JSON must describe the certificate
  the installed app is actually signed with (the Play app-signing certificate
  when Play re-signs the AAB, otherwise the upload certificate itself). Rotate
  all three together; the test fails if the JSON changes without the constant.
- iOS universal links need `/.well-known/apple-app-site-association` from a build
  that had `TEAM_ID` set, and iOS caches association files per install — a
  re-install, not an update, is what proves verification.
- `burgonomics.com` and `burgonomics.netlify.app` are shared with the customer
  app: their `.well-known` files must list both packages, or Android binds the
  host to a single app.
- Incoming verified links are consumed and routed:
  `src/shared/platform/appLinkRouter.tsx` handles both lifecycle cases, cold
  launch via `App.getLaunchUrl()` and warm links via
  `App.addListener('appUrlOpen')`, registered once by `initAppLinkRouting` from
  `nativeBootstrap.ts`; `<DeepLinkRouter />` inside the router in `App.tsx`
  performs the in-app navigation. It accepts only `https:` on an exact host
  from `APP_LINK_HOSTS` (`burgonomics.com`, `partner.burgonomics.com`;
  `burgonomics.netlify.app` is retired under ledger P-85 and refused in-app
  even where legacy native manifests still declare it) with a single `/orders/<id>` or `/tickets/<id>`
  path (id: letters, digits, `_`, `-`, at most 128 chars, deny-by-default);
  anything else navigates nowhere. Push-payload routing is a separate path and
  still lives in `deepLinkRouter.ts`.

Simulator jobs use an explicit macOS-only non-live fixture and --mode staging to compile without account credentials. These jobs never archive/export a store artifact. Production Android and Apple archive jobs still require all production configuration secrets and fail clearly if absent. Do not submit simulator artifacts.

## Signed release gates (both platforms)

Neither signed lane can run from a plain manual dispatch. Android
(`ci.yml` / `release-aab`) and iOS (`ios-distribution.yml` /
`distribute-ios`) each require ALL of: the manual-dispatch boolean input, the
default-off repository variable (`ANDROID_RELEASE_ENABLED` /
`IOS_DISTRIBUTION_ENABLED` set to exactly `true`), a ref that is exactly the
repository's default branch, and the named environment (`android-release` /
`ios-distribution`). Both then re-check the exact values in a first, key-free
Python step, because YAML `==` is case-insensitive. Each lane also declares a
job-level `concurrency` group (`android-release` / `ios-release`) with
`cancel-in-progress: false`, so two signed runs queue instead of racing.
Concurrency only serialises runs; it does not allocate distinct build numbers.
The version bump is not committed: `scripts/bump-release-version.mjs` derives
`committed + 1 + offset` from the committed file on every run. A repeat release
from the same commit with the default `version_offset` of 0 therefore produces
the same candidate build number, and the store rejects the duplicate upload.
For a second build from the same commit, dispatch with an explicit
`version_offset > 0` (or a `version_code` above the committed value); any
explicit value that does not strictly exceed the committed number fails closed
before signing.

Environment protection (required reviewers) is a repository setting and cannot
be verified from in-repo state, so confirm it in Settings > Environments before
treating either environment as an approval boundary.

## Package.resolved (Capacitor SwiftPM)

`ios/App/CapApp-SPM/Package.swift` pins `capacitor-swift-pm` to the exact
version npm installed (`@capacitor/ios`, asserted by
`scripts/configure-ios-firebase.test.mjs`) and `firebase-ios-sdk` to 12.7.0.
No `Package.resolved` is committed: it can only be produced by a real SwiftPM
resolve, and a hand-written one would be a fabricated lockfile. On a Mac, run
`xcodebuild -project ios/App/App.xcodeproj -scheme App -resolvePackageDependencies`
and commit the generated `ios/App/App.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved`
(or the `CapApp-SPM` equivalent) before tagging a release, so an archive
resolves the inspected graph instead of whatever the day's tags offer.

