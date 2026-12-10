# launch-store

A command-line tool that builds, signs, uploads, and submits React Native and Expo apps to the App Store and Google Play. It runs on your Mac with your own store keys.

This is a community project. It is not affiliated with, authorized or endorsed by Apple or Google.

## Why

You **spend as little time as possible in App Store Connect and Play Console**. After a few one-time steps, one command takes a release from source to testers, and another sends it to review or to its Play track. Store listings, screenshots, testers, prices, and products live in one `launch.config.ts` file, next to your code.

It talks to the official App Store Connect API and the official Google Play SDK. There is no cloud build and no relay server, and your keys stay in the macOS keychain.

## Quick start

You need [Node.js](https://nodejs.org/) 24.18 or newer. iOS builds need macOS and Xcode. Android builds use the Gradle wrapper of your app.

### 1. Do the one-time store steps

Apple has no API for these, so do them once in App Store Connect:

1. In **Users and Access → Integrations**, create an **App Manager** API key and download its `.p8` file. Note the key ID and the issuer ID.
2. Create the app record and connect its bundle ID. There is no `POST /v1/apps`.
3. Accept the agreements, and fill in tax and banking.

For Android, create a Play service account with Android Publisher access and download its `.json` key.

### 2. Install and set up

```bash
npm install -g launch-store
launch init
```

Run `launch init` from your app folder. It writes `launch.config.ts`, asks for the path of the `.p8` key and the service account `.json` file, and saves their contents in the macOS keychain. It never stores the path.

### 3. Check the setup

```bash
launch doctor
```

It checks your tools, credentials, and store prerequisites, and names each step that is still missing.

### 4. Upload a build

```bash
launch upload --dry-run
launch upload
```

The dry run shows the plan and the next build numbers without changing anything. `launch upload` builds, signs, and uploads to TestFlight and the Play internal track.

## Usage

### Release flow

| Command | What it does |
| --- | --- |
| `launch build` | Build and sign a local IPA or AAB without uploading. |
| `launch upload` | Build, sign, and upload to TestFlight and the Play internal track. |
| `launch submit` | Send the processed iOS build to App Review. Promote the Play version code from `internal` (or `--from-track`) to the configured track. |
| `launch release` | Publish an approved iOS version that waits for you (`ios.releaseType: 'manual'`). |
| `launch share` | Upload an AAB to Play internal app sharing and print its install link. |
| `launch status` | Show the last upload. `--live` reads live store state, `--readiness` lists the manual steps left. |
| `launch rollout status\|hold\|resume\|schedule\|complete` | Read, pause, resume, start, or finish an Apple phased release or a Play staged rollout. |

On iOS, `upload` creates the bundle ID, signing certificate, and App Store profile when they are missing, then builds, exports, uploads, and waits for processing. `submit` creates or attaches the version, sets the release timing, and submits for review. iOS versions release on their own after approval unless `ios.releaseType` is `'manual'`.

On Android, `upload` opens a Play edit, uploads the AAB to the internal track, uploads the R8 `mapping.txt` when the build made one (so Play crash reports are readable), checks the edit, and commits it. Release notes, staged rollout, and the "error if changes are already in review" commit are set in `launch.config.ts`.

Use `launch build --platform ios` or `launch build --platform android` to produce a release artifact for inspection or separate distribution. It uses the same build numbering and signing as `upload` and prints the artifact path. Build-only still uses store credentials for preflight and, in remote version mode, to look up the next number. It can provision missing iOS signing assets. On Android it uses the registered upload keystore if supplied, or the project's existing Gradle signing configuration. It does not upload a build or update `launch status`'s last-upload record. Add `--yes` for CI or `--dry-run` to preview without compiling or provisioning.

Google Play has no API to publish changes that managed publishing holds, so `launch release --platform android` explains where to publish them in Play Console. Play has no API to schedule a future rollout either, so `rollout schedule --platform android` returns the `PLAY_ROLLOUT_SCHEDULE` manual step with its source link. Apple has no API for an instant install link; TestFlight is the way there.

### Build numbers

You write `ios.version` and `android.version` in `launch.config.ts`. launch picks the build number and version code.

- With `appVersionSource: 'remote'` (the default, like the [EAS remote version source](https://docs.expo.dev/build-reference/app-versions/)), `upload` takes the highest build number of that version in App Store Connect and the highest version code in Play, and adds 1. It never goes below `ios.buildNumber` and `android.versionCode`.
- With `appVersionSource: 'local'`, every command uses the numbers in `launch.config.ts` as written, so raise them before each upload.

`upload` writes the numbers into the Xcode and Gradle projects before it builds, so commit or discard that change afterwards. `submit` and `testflight` use the newest processed build of `ios.version` and the newest version code on the track they promote from.

### Expo apps without ios/ or android/

When `ios/` or `android/` is missing in an Expo app, `launch build` and `launch upload` ask to run the app's own [Expo prebuild](https://docs.expo.dev/workflow/prebuild/) (`node_modules/.bin/expo prebuild --platform <platform>`), and `--yes` approves it. Prebuild may change `package.json`, installs packages, and needs network, so commit or stash your changes first. launch never passes `--clean`, never downloads Expo, and adds no dependency of its own. `launch doctor` warns about a folder that prebuild can create, and fails when Expo is not installed or the app is not an Expo app.

### Store settings

| Command | What it does |
| --- | --- |
| `launch plan` | Show what `launch.config.ts` would change in the stores. Read only. |
| `launch sync` | Apply that change after one confirmation. |
| `launch snapshot list\|diff\|restore <id>` | List, compare, or put back the store states `sync` saved before it wrote. |
| `launch adopt` | Pull live store settings into `launch.config.ts` after one confirmation. |
| `launch prices <amount> <code>` | List what one price becomes in every region, before you write it. |

`plan` and `sync` cover store listing text, Apple screenshots and Play images, Apple review details, TestFlight groups and Play testers, in-app purchases, subscriptions with intro offers and offer codes, Play one-time products and subscriptions, app price, countries, accessibility labels, Wallet IDs, EU distribution, in-app events, custom product pages, the App Clip card, Game Center, and product page tests. Images are compared by SHA-256, so an unchanged group is never uploaded again. Apple listing and screenshot changes apply only while the app and version can still be edited. Play changes go into one edit committed with `ERROR_IF_IN_REVIEW`.

`adopt` reads the live store listing, accessibility labels, product page tests, and the declared Wallet IDs and EU distribution domains. The rewrite drops comments; other settings stay as you wrote them.

### TestFlight, reviews, and reports

| Command | What it does |
| --- | --- |
| `launch testflight status` | Beta review state and what to test for the build in `launch.config.ts`. |
| `launch testflight submit` | Set what to test, add the build to groups, and send it to beta review. |
| `launch testflight feedback` | The 50 newest tester screenshots and the 50 newest crash reports. |
| `launch testflight crash-log <id>` | The crash log of one crash report. |
| `launch reviews list\|get <id>` | The newest customer reviews and their replies. |
| `launch reviews reply <id> "<reply>"` | Publish or replace the reply to one review. |
| `launch team users\|sandbox-testers` | App Store Connect team members, and sandbox Apple Accounts. Read only. |
| `launch reports sales <date>` | Sales summary for a `YYYY-MM-DD`, `YYYY-MM`, or `YYYY`. Needs `ios.vendorNumber`. |
| `launch reports finance <YYYY-MM>` | Finance report for one Apple fiscal month, every region (`ZZ`). |
| `launch reports vitals` | Daily Play crash and ANR rates for the last 28 days. |

Play returns only production reviews with words written or changed in the last week, and a Play reply can have at most 350 characters. `launch reports vitals` reads the daily crash rate, user-perceived crash rate, ANR rate, and user-perceived ANR rate from the Play Developer Reporting API, for the 28 days before the newest day Play has finished counting; dates are in America/Los_Angeles, and the service account needs “View app information (read-only)”. Report columns keep the names Apple sends.

### Signing

| Command | What it does |
| --- | --- |
| `launch credentials certificates list\|create\|revoke <id>` | Apple distribution certificates. `create` also makes an App Store profile. |
| `launch credentials profiles list\|create\|delete <id>` | App Store provisioning profiles. |
| `launch credentials devices list\|register <name> <udid>\|disable <id>` | Apple test devices. Apple cannot delete one, so `disable` retires it. |
| `launch credentials keystore status\|create\|import <file>` | The Android upload keystore. |

`keystore create` makes an upload key with `keytool`, and `keystore import` reads an existing one with the `LAUNCH_ANDROID_UPLOAD_*` passwords. Both refuse to replace a saved keystore, because a new upload key needs a reset in Play Console. `keystore status` shows only where the keystore is stored, its alias, and its SHA-256 fingerprint.

### Moving from EAS or fastlane

```bash
launch migrate eas --dry-run
launch migrate fastlane --out ./launch --force --json
```

`launch migrate` reads `eas.json`, `app.json`, and `credentials.json`, or the fastlane `Appfile`, `Fastfile`, `Matchfile`, `Supplyfile`, `Deliverfile`, and `metadata/` folder. It writes `launch.config.ts` and `migration-report.md`, which lists what was mapped, what was skipped, and what needs your attention. It keeps an existing `launch.config.ts` unless you pass `--force`. It never copies passwords, tokens, `.env` values, the match `git_url`, or fastlane `review_information`: only key names, file paths, and the key alias move over.

### Flags

| Flag | What it does |
| --- | --- |
| `--platform ios\|android` | Work on one platform. |
| `--yes`, `-y` | Skip confirmation prompts, for CI. |
| `--json` | Print `{ "schemaVersion": 1, ... }` for scripts and agents. |
| `--dry-run` | Preview `build`, `upload`, `sync`, or `migrate` without writing. |
| `--config <path>` | Use another `launch.config.ts`. |
| `--version-code <n>` | Target one Play release (`submit`, `rollout`). |
| `--from-track <name>` | Promote from this Play track instead of `internal` (`submit`). |
| `--aab <path>` | Share this AAB instead of building one (`share`). |

Exit codes are `0` for success, `1` for a runtime or preflight failure, and `2` for a usage error. `launch --help` lists every command and flag.

### Settings

`launch init` writes `launch.config.ts`. Run it again to change one part: it shows a menu (project, iOS app, iOS release, Apple key, Android app, Android release, Play key, or adding the other platform), asks only about the parts you pick with your saved answers filled in, and leaves the rest alone.

A short example:

```ts
import type { LaunchSettings } from 'launch-store';

export default {
  name: 'Demo',
  projectPath: '.',
  appVersionSource: 'remote',
  ios: {
    name: 'Demo',
    bundleId: 'com.example.demo',
    version: '1.0.0',
    buildNumber: 1,
    scheme: 'Demo',
    projectPath: '.',
    releaseType: 'afterApproval',
  },
  android: {
    name: 'Demo',
    packageName: 'com.example.demo',
    version: '1.0.0',
    versionCode: 1,
    track: 'production',
    projectPath: '.',
    rolloutFraction: 0.1,
  },
} satisfies LaunchSettings;
```

[docs/settings.md](docs/settings.md) has a full example and every setting: listings, screenshots, prices, countries, testers, products, subscriptions, events, and more.

### Credentials

Interactive runs save secrets in the macOS keychain:

| Keychain item | What it holds |
| --- | --- |
| `launch:apple` | Apple key ID, issuer ID, and `.p8` private key |
| `launch:google:<package>` | Play service account JSON |
| `launch:ios:<bundle>:identity` | The signing identity launch made |
| `launch:android:<package>:upload-keystore` | Android upload keystore with its passwords and alias |

For CI, or on a machine without the macOS keychain, use environment variables:

```bash
LAUNCH_APPLE_KEY_ID=...
LAUNCH_APPLE_ISSUER_ID=...
LAUNCH_APPLE_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----..."
LAUNCH_GOOGLE_SERVICE_ACCOUNT='{"client_email":"...","private_key":"..."}'
LAUNCH_ANDROID_UPLOAD_KEYSTORE="<base64 keystore>"
LAUNCH_ANDROID_UPLOAD_KEYSTORE_PASSWORD=...
LAUNCH_ANDROID_UPLOAD_KEY_ALIAS=upload
LAUNCH_ANDROID_UPLOAD_KEY_PASSWORD=...   # optional; defaults to the keystore password
```

## How it works

One runner starts every outside tool: `xcodebuild`, `openssl`, the Gradle wrapper, `keytool`, Expo, and the macOS `security` command. It can stop a command that runs past its time limit, and it strips every `LAUNCH_*` variable from the environment, so Xcode, Gradle, and Expo never see your keys. A command gets a secret only when launch hands it over on purpose, as Gradle does through `ORG_GRADLE_PROJECT_` variables, never on the command line.

Apple calls use `fetch` and `node:crypto` to sign the App Store Connect token. Play calls use the official `@googleapis/androidpublisher` SDK. Those two, plus `@clack/prompts` for the prompts, are the only runtime dependencies.

Secrets are never written to `.launch`, logs, or the repo. Local state in `.launch/state.json` under `projectPath` holds only signing IDs and the last upload result. Before `sync` writes, it saves the store state it is about to change in `.launch/snapshots`, so `launch snapshot restore` can put it back.

When a step has no API, launch does not pretend to automate it. It stops with the exact manual step and the official page that says so.

Releases are published to npm with provenance from a GitHub release.

## Upgrading to 1.0.0

Version 1.0 is a full rebuild with a new command set. It is not compatible with the 0.x commands.

- Run `launch init`, or `launch migrate eas|fastlane`, to write a new `launch.config.ts`.
- Run `launch doctor` to see what is still missing.
- The 0.x CLI stays on npm as `launch-store@0.33.2` and in git as the `v0.33.2` tag.

## Status and scope

Active. Version **1.0.0** is the current npm release.

Included:

- Every command above, with `--json` output, a read-only `plan`, `status`, and upload dry run, and exact manual steps with official source links
- iOS signing, upload, App Review submission, and phased release through the App Store Connect API
- Android AAB upload, release notes, staged rollout, and track release through the official Google SDK
- Plain config checks with no schema runtime
- The macOS keychain, and `LAUNCH_*` environment variables for CI

Not included:

- Apple promotional offers, an MCP server, cloud builds, and a provider registry
- Compatibility with the 0.x CLI
- A Windows or Linux keychain; use environment variables there

## Help

Start with `launch doctor`. It lists each check that needs attention and why. `launch status --readiness` lists the store steps that still need a person, with the official page for each.

Found a bug or a missing store step? [Open an issue](https://github.com/YosefHayim/launch-store/issues).

## Development

From the repo root, with [Node.js](https://nodejs.org/) 24.18 and [pnpm](https://pnpm.io/) 10:

```bash
pnpm install
pnpm check
pnpm launch --help
```

`pnpm check` lints, typechecks, tests, then builds. Tests use `node:test` with fake `fetch`, command runners, keychain, and store clients, so they make no live store calls.

## License

MIT.
