# launch commands

Every command, flag and credential. Back to the [README](../README.md). The settings file has [its own page](settings.md).

## Release

| Command | What it does |
| --- | --- |
| `launch init` | Write `launch.config.ts` and save your store keys. Run it again to change one part. |
| `launch doctor` | Check tools, keys and store access, and name each step that is still missing. |
| `launch upload` | Build, sign, and upload to TestFlight and the Play internal track. |
| `launch submit` | Send the processed iOS build to App Review. Promote the Play version code from `internal` (or `--from-track`) to the configured track. |
| `launch release` | Publish an approved iOS version that waits for you (`ios.releaseType: 'manual'`). |
| `launch rollout status\|hold\|resume\|schedule\|complete` | Read, pause, resume, start, or finish an Apple phased release or a Play staged rollout. |
| `launch status` | Show the last upload. `--live` reads live store state, `--readiness` lists the manual steps left, each with the page where you do it. |
| `launch share` | Upload an AAB to Play internal app sharing and print its install link. |

**iOS upload.** `upload` creates the bundle ID, signing certificate, and App Store profile when they are missing. Then it builds, exports, uploads, and waits up to about 30 minutes for Apple to process the build. If Apple rejects the build, it stops and shows the reason.

**iOS review.** `submit` creates or attaches the version, sets the release timing, and submits it for review. The version goes live by itself after approval, unless `ios.releaseType` is `'manual'`.

**Android upload.** `upload` opens a Play edit, uploads the AAB to the internal track, uploads the R8 `mapping.txt` when the build made one (so Play crash reports are readable), checks the edit, and commits it. Release notes and the staged rollout come from `launch.config.ts`.

**What the stores have no API for.** Google Play can't publish changes that managed publishing holds, so `launch release --platform android` explains where to publish them in Play Console. It can't schedule a future rollout either, so `rollout schedule --platform android` shows that manual step with a link to Play Console. Apple has no API for an instant install link, so testers use TestFlight.

### Build numbers

You write `ios.version` and `android.version` in `launch.config.ts`. launch picks the build number and version code.

- With `appVersionSource: 'remote'` (the default, like the [EAS remote version source](https://docs.expo.dev/build-reference/app-versions/)), `upload` takes the highest build number of that version in App Store Connect and the highest version code in Play, and adds 1. It never goes below `ios.buildNumber` and `android.versionCode`.
- With `appVersionSource: 'local'`, every command uses the numbers in `launch.config.ts` as written, so raise them before each upload.

`upload` writes the numbers into the Xcode and Gradle projects before it builds, so commit or discard that change afterwards. `submit` and `testflight` use the newest processed build of `ios.version` and the newest version code on the track they promote from.

### Expo apps without ios/ or android/

When `ios/` or `android/` is missing in an Expo app, `launch upload` asks to run the app's own [Expo prebuild](https://docs.expo.dev/workflow/prebuild/) (`node_modules/.bin/expo prebuild --platform <platform>`), and `--yes` approves it. Prebuild may change `package.json`, installs packages, and needs network, so commit or stash your changes first. launch never passes `--clean` and never downloads Expo.

`launch doctor` warns about a folder that prebuild can create, and fails when Expo is not installed or the app is not an Expo app.

## Store settings

| Command | What it does |
| --- | --- |
| `launch plan` | Show what `launch.config.ts` would change in the stores. Read only. |
| `launch sync` | Apply that change after one confirmation. |
| `launch snapshot list\|diff\|restore <id>` | List, compare, or put back the store states `sync` saved before it wrote. |
| `launch adopt` | Pull live store settings into `launch.config.ts` after one confirmation. |
| `launch prices <amount> <code>` | List what one price becomes in every region, before you write it. |

**What `plan` and `sync` cover**

| | App Store | Google Play |
| --- | --- | --- |
| Listing | Text, screenshots, review details, accessibility labels | Text, images |
| Money | App price, in-app purchases, subscriptions, intro offers, offer codes | One-time products, subscriptions, free trials |
| Reach | Countries, custom product pages, product page tests, in-app events, App Clip card | Countries: compared only, change them in Play Console |
| Testers | TestFlight groups | Tester groups |
| Other | Game Center, Wallet IDs, EU distribution | Data safety |

Images are compared by SHA-256, so an unchanged group is never uploaded again. Apple listing and screenshot changes apply only while the app and version can still be edited. Play listing, image and tester edits are committed with `ERROR_IF_IN_REVIEW`.

**What can be put back.** Before `sync` writes, it saves the live Apple store listing, accessibility labels, product page tests, Wallet IDs and EU distribution domains in `.launch/snapshots`, when it is about to change them. `launch snapshot restore` puts those back. Prices, products, screenshots, testers and everything on Google Play are not saved, so read the plan before you approve it.

**What `adopt` reads.** The same five Apple areas. The rewrite drops comments from `launch.config.ts`. Other settings stay as you wrote them.

## TestFlight, reviews and reports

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

Play returns only production reviews with words written or changed in the last week, and a Play reply can have at most 350 characters.

`launch reports vitals` reads the daily crash rate, user-perceived crash rate, ANR rate, and user-perceived ANR rate from the Play Developer Reporting API, for the 28 days before the newest day Play has finished counting. Dates are in America/Los_Angeles. The service account needs "View app information (read-only)". Report columns keep the names Apple sends.

## Signing

| Command | What it does |
| --- | --- |
| `launch credentials certificates list\|create\|revoke <id>` | Apple distribution certificates. `create` also makes an App Store profile. |
| `launch credentials profiles list\|create\|delete <id>` | App Store provisioning profiles. |
| `launch credentials devices list\|register <name> <udid>\|disable <id>` | Apple test devices. Apple cannot delete one, so `disable` retires it. |
| `launch credentials keystore status\|create\|import <file>` | The Android upload keystore. |

`keystore create` makes an upload key with `keytool`, and `keystore import` reads an existing one with the `LAUNCH_ANDROID_UPLOAD_*` passwords. Both refuse to replace a saved keystore, because a new upload key needs a reset in Play Console. `keystore status` shows only where the keystore is stored, its alias, and its SHA-256 fingerprint.

## Moving from EAS or fastlane

```bash
launch migrate eas --dry-run
launch migrate fastlane --out ./launch
```

`launch migrate` reads `eas.json`, `app.json`, and `credentials.json`, or the fastlane `Appfile`, `Fastfile`, `Matchfile`, `Supplyfile`, `Deliverfile`, and `metadata/` folder. It writes `launch.config.ts` and `migration-report.md`, which lists what was mapped, what was skipped, and what needs your attention. It keeps an existing `launch.config.ts` unless you pass `--force`.

It never copies passwords, tokens, `.env` values, the match `git_url`, or fastlane `review_information`. Only key names, file paths, and the key alias move over.

## Flags

| Flag | What it does |
| --- | --- |
| `--platform ios\|android` | Work on one platform. |
| `--yes`, `-y` | Skip confirmation prompts, for CI. |
| `--json` | Print `{ "schemaVersion": 1, ... }` for scripts and agents. Every command except `init` and `upload` has it. |
| `--dry-run` | Preview `upload`, `sync`, or `migrate` without writing. |
| `--config <path>` | Use another `launch.config.ts`. |
| `--version-code <n>` | Target one Play release (`submit`, `rollout`). |
| `--from-track <name>` | Promote from this Play track instead of `internal` (`submit`). |
| `--aab <path>` | Share this AAB instead of building one (`share`). |

Exit codes are `0` for success, `1` for a runtime or preflight failure, and `2` for a usage error. `launch --help` lists every command and flag.

## Credentials

Interactive runs save secrets in the macOS keychain:

| Keychain item | What it holds |
| --- | --- |
| `launch:apple` | Apple key ID, issuer ID, and `.p8` private key |
| `launch:google:<package>` | Play service account JSON |
| `launch:ios:<bundle>:identity` | The signing identity launch made |
| `launch:android:<package>:upload-keystore` | Android upload keystore with its passwords and alias |
| `launch:apple:demo-account-password:<bundle>` | Password of the App Review demo account. [You save this one yourself](settings.md#iossubmissiondetails) |

For CI, or on a machine without the macOS keychain, use environment variables:

```bash
LAUNCH_APPLE_KEY_ID=...
LAUNCH_APPLE_ISSUER_ID=...
LAUNCH_APPLE_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----..."
LAUNCH_APPLE_DEMO_ACCOUNT_PASSWORD=...   # only when ios.submissionDetails.demoAccount.required is true
LAUNCH_GOOGLE_SERVICE_ACCOUNT='{"client_email":"...","private_key":"..."}'
LAUNCH_ANDROID_UPLOAD_KEYSTORE="<base64 keystore>"
LAUNCH_ANDROID_UPLOAD_KEYSTORE_PASSWORD=...
LAUNCH_ANDROID_UPLOAD_KEY_ALIAS=upload
LAUNCH_ANDROID_UPLOAD_KEY_PASSWORD=...   # optional; defaults to the keystore password
```

## Where your keys go

One runner starts every outside tool: `xcodebuild`, `openssl`, the Gradle wrapper, `keytool`, Expo, and the macOS `security` command. It strips every `LAUNCH_*` variable from the environment, so Xcode, Gradle, and Expo never see your keys. A command gets a secret only when launch hands it over on purpose, as Gradle does through `ORG_GRADLE_PROJECT_` variables, never on the command line. The runner can also stop a command that runs past its time limit.

launch talks to the official App Store Connect API with Node's own `fetch` and `node:crypto`, and to Google Play with the official `@googleapis/androidpublisher` SDK. `launch init` asks for the path of each key file, saves the contents in the keychain, and never stores the path.

Secrets are never written to `.launch`, logs, or the repo. `.launch/state.json` holds only signing IDs and the last upload result.
