# launch-store

A minimal interactive CLI for publishing React Native / Expo apps. It builds, signs, and uploads iOS and Android releases for testing, then publishes them when you say so. The goal is simple: the builder does the minimum possible time in Apple Developer and Google Play.

Install it once and run it from any app folder (Node 24.18 or newer):

```bash
npm install -g launch-store
launch init
```

Version 1.0 is a full rebuild and replaces the 0.x commands. See [Scope](#scope).

## Commands

```bash
launch init     # write or change launch.config.ts, save credentials in the macOS keychain
launch doctor   # check tools, credentials, and store prerequisites
launch upload   # build, sign, and upload to TestFlight and the Play internal track
launch share    # upload an AAB to Play internal app sharing and print its install link
launch submit   # send the iOS build to App Review; promote the Play build to its track
launch release  # publish an approved iOS version that waits for you (manual release)
launch status   # show the last upload
launch rollout status   # read live phased-release or Play track state
launch rollout hold     # pause an Apple phased release or halt a Play rollout
launch rollout resume   # resume a paused or halted rollout
launch rollout schedule # start Apple's seven-day phased release
launch rollout complete # release to every user now (Apple phased release or Play staged rollout)
launch plan     # read-only diff of store details against launch.config.ts
launch sync     # apply that diff (listing text, screenshots, review details, testers, products, app price, countries, accessibility labels, Wallet IDs, EU distribution, offer codes, in-app events, custom product pages, App Clip card, Game Center)
launch prices   # read-only list of what one price becomes in every region
launch reviews list     # newest customer reviews with their replies
launch reviews get <id> # one review
launch reviews reply <id> "<reply>"  # publish or replace the reply to one review
launch snapshot list    # store states sync saved before it wrote
launch snapshot diff <id>    # what restoring a snapshot would change
launch snapshot restore <id> # put a snapshot back
launch adopt                 # pull live store settings into launch.config.ts
launch testflight status     # beta review state and what to test for the configured build
launch testflight submit     # set what to test, add the build to groups, send it to beta review
launch testflight feedback   # newest tester screenshots and crash reports
launch testflight crash-log <id>  # the crash log of one crash report
launch team users            # App Store Connect team members and their roles
launch team sandbox-testers  # sandbox Apple Accounts for in-app purchase tests
launch reports sales <date>  # sales summary for a day, month, or year
launch reports finance <YYYY-MM>  # finance report for one Apple fiscal month
launch reports vitals        # daily Play crash and ANR rates for the last 28 days
launch credentials certificates list|create|revoke <id>  # Apple distribution certificates
launch credentials profiles list|create|delete <id>      # App Store provisioning profiles
launch credentials devices list|register <name> <udid>|disable <id>  # Apple test devices
launch credentials keystore status|create|import <file>  # Android upload keystore
launch migrate eas|fastlane  # write launch.config.ts from an EAS or fastlane setup
```

`upload` takes a release from source to testers: TestFlight on iOS, the internal track on Android. `submit` sends that same build onward: it submits the processed iOS build for App Review and promotes the Play version code from internal to the configured track. `release` publishes an iOS version that App Review approved with `ios.releaseType: 'manual'`. Google Play has no API to publish changes that managed publishing holds, so `launch release --platform android` only explains where to publish them in Play Console.

### Build numbers

You or an agent write `ios.version` and `android.version` in `launch.config.ts`; Launch picks the build number and version code. With `appVersionSource: 'remote'` (the default, like the [EAS remote version source](https://docs.expo.dev/build-reference/app-versions/)), `launch upload` takes the highest build number of that version in App Store Connect and the highest version code in Play, adds 1, and never goes below `ios.buildNumber` and `android.versionCode`. `submit` and `testflight` then use the newest processed build of `ios.version`, and the newest version code on the track it promotes from. With `appVersionSource: 'local'`, every command uses the numbers in `launch.config.ts` as written, so raise them before each upload. `launch upload --dry-run` shows the next numbers. `upload` writes them into the native Xcode and Gradle projects before it builds, so commit or discard that change after the upload. There is no `launch version` command.

When `ios/` or `android/` is missing in an Expo app, `launch upload` asks to run the app's own [Expo prebuild](https://docs.expo.dev/workflow/prebuild/) (`node_modules/.bin/expo prebuild --platform <platform>`) to create it, and `--yes` approves it. Prebuild may change `package.json`, installs packages, and needs network, so commit or stash your changes first. Launch never passes `--clean`, never downloads Expo, and adds no dependency of its own. `launch doctor` warns about a folder that prebuild can create, and fails when Expo is not installed or the app is not an Expo app.

Flags:

```bash
launch upload --platform ios
launch upload --platform android
launch upload --dry-run        # read-only plan; no builds, uploads, or store changes
launch upload --yes            # non-interactive / CI
launch share --aab app/build/outputs/bundle/release/app-release.aab --yes --json
launch submit --platform ios --yes
launch submit --platform android --version-code 12 --json
launch submit --platform android --version-code 12 --from-track beta --yes
launch release --platform ios --yes
launch doctor --config ./apps/demo/launch.config.ts
launch doctor --json
launch status --json
launch status --live --json    # query live Apple/Play state; no release side effects
launch status --readiness --json
launch rollout status --json
launch rollout hold --platform ios --yes
launch rollout resume --platform android --version-code 12 --yes --json
launch rollout schedule --platform ios --yes
launch prices 0.99 USA --platform ios        # Apple's equal price in every territory
launch prices 0.99 USD --platform android    # Play's converted price in every region
launch reviews list --platform ios --json
launch reviews reply 4f2c --platform android "Fixed in 1.2, thanks!" --yes
launch testflight submit --yes --json
launch testflight feedback --json
launch team users --json
launch reports sales 2026-11 --json
launch credentials devices register "QA iPhone" 00008110-0012345678 --yes --json
launch migrate eas --dry-run           # show what would be written
launch migrate fastlane --out ./launch --force --json
```

`launch migrate` reads `eas.json`, `app.json`, and `credentials.json`, or the fastlane `Appfile`, `Fastfile`, `Matchfile`, `Supplyfile`, `Deliverfile`, and `metadata/` folder. It writes `launch.config.ts` and `migration-report.md`, which lists what was mapped, what was skipped, and what needs your attention. It keeps an existing `launch.config.ts` unless you pass `--force`. It never copies passwords, tokens, `.env` values, the match `git_url`, or fastlane `review_information`: only key names, file paths, and the key alias move over.

Play returns only production reviews with words written or changed in the last week, and a Play reply can have at most 350 characters.

`--json` emits `{ "schemaVersion": 1, ... }`. Exit codes are `0` for success, `1` for runtime or preflight failure, and `2` for usage errors. `--live` opens a transient Play edit for the read but never validates or commits it, and lists every Play track with its releases (`androidTracks`).

`rollout` is the first added workflow root. `plan` and `sync` keep store details in line with `launch.config.ts`: Apple review details and store listing text (app name, subtitle, description, keywords, what's new, URLs per locale), Apple screenshots per locale and placement group, Play listing text (title, short and full description, video per language), and Play images per language and image type, TestFlight groups and their testers, Play testers per track, App Store in-app purchases, App Store subscriptions with an introductory offer and offer codes, Play one-time products, Play subscriptions with base plans and a free trial, App Store countries, App Store accessibility labels, Apple Pay merchant IDs and Wallet pass type IDs, EU alternative distribution domains, key, and catalog URL, App Store in-app events, App Store custom product pages, the default App Clip card, Game Center achievements and leaderboards, and a check of Play countries. Images are compared by SHA-256, so an unchanged group is never uploaded again. Apple listing and screenshot changes apply only while the app and version can still be edited; Play changes go into one edit committed with `ERROR_IF_IN_REVIEW`. Still to add one workflow family at a time: `catalog`. There is no root per store endpoint.

## What still needs the store UI

Three one-time Apple steps cannot be automated away with an App Store Connect API key:

1. Create an **App Manager** API key in Users and Access → Integrations and download its `.p8`.
2. Create the App Store app record and connect its bundle ID. There is no `POST /v1/apps`.
3. Accept agreements, tax, and banking.

After that, `launch upload` automates bundle ID creation, signing certificate creation, App Store provisioning profile creation, Xcode build/export, IPA upload, and the build-processing wait. `launch submit` then handles version creation/attachment, release timing, and App Review submission. By default iOS versions are set to release automatically after approval; set `ios.releaseType` to `'manual'` to hold the approved version, then run `launch release --platform ios` to release it (`appStoreVersionReleaseRequests`).

Android needs a Play service account with Android Publisher access. `init` stores it in the macOS keychain. `launch upload` opens a Play edit, uploads the AAB to the internal track, uploads the R8 `mapping.txt` from `android/app/build/outputs/mapping/release/` when the build made one (so Play crash reports are readable), validates the edit, and commits it. `launch submit` promotes the newest version code on that track to the configured track, from `internal` or the track named by `--from-track`; when the configured track is `internal`, it changes nothing. Play release notes, staged rollouts, and a safe “error if changes are already in review” commit policy are config-driven.

`launch share` builds the release AAB (or takes `--aab`) and uploads it with `internalappsharingartifacts.uploadbundle`. It needs no edit, track, or review, and prints the install link, SHA-256, and signing certificate fingerprint. Apple has no API for an instant install link; TestFlight is the way there.

`launch rollout` covers post-release control that the APIs support: Apple phased-release scheduling, hold, and resume use the documented phased-release endpoints; Play hold and resume use `edits.tracks.update` plus validate and commit. Play has no public endpoint to schedule a future rollout, so `rollout schedule --platform android` returns the exact `PLAY_ROLLOUT_SCHEDULE` manual blocker with its source URL instead of pretending to automate it.

## Config

Run `launch init`, or write `launch.config.ts` yourself. The file imports only a type, so it also runs when `launch-store` is installed globally and not in the project:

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
    listing: {
      'en-US': {
        appInfo: { name: 'Demo', subtitle: 'Calm puzzles' },
        appStoreVersion: { description: 'A calm puzzle game.', keywords: 'puzzle,calm' },
      },
    },
    screenshots: {
      'en-US': { APP_IPHONE_67: ['store/ios/home.png', 'store/ios/level.png'] },
    },
    price: { territory: 'USA', amount: '0.99' },
    countries: ['USA', 'GBR'],
    accessibility: { IPHONE: ['supportsVoiceover', 'supportsDarkInterface'] },
    walletIds: { merchantIds: { 'merchant.com.example.app': 'Example Pay' } },
    testers: { Friends: ['friend@example.com'] },
    testflight: { whatToTest: { 'en-US': 'Try paying with a card.' }, groups: ['Friends'] },
    inAppPurchases: {
      coins_100: {
        type: 'CONSUMABLE',
        referenceName: '100 coins',
        localizations: { 'en-US': { name: '100 coins', description: 'A bag of coins.' } },
        price: { territory: 'USA', amount: '0.99' },
      },
    },
    subscriptionGroups: {
      Premium: {
        localizations: { 'en-US': { name: 'Premium' } },
        subscriptions: {
          premium_monthly: {
            referenceName: 'Premium monthly',
            period: 'ONE_MONTH',
            localizations: { 'en-US': { name: 'Premium', description: 'Every level, every month.' } },
            price: { territory: 'USA', amount: '4.99' },
            introductoryOffer: { mode: 'FREE_TRIAL', duration: 'ONE_WEEK', periods: 1, amount: null },
          },
        },
      },
    },
  },
  android: {
    name: 'Demo',
    packageName: 'com.example.demo',
    version: '1.0.0',
    versionCode: 1,
    track: 'production',
    projectPath: '.',
    releaseNotes: { 'en-US': 'Faster startup.' },
    rolloutFraction: 0.1,
    listing: {
      'en-US': { title: 'Demo', shortDescription: 'Calm puzzles', fullDescription: 'A calm puzzle game.' },
    },
    images: {
      'en-US': { icon: ['store/android/icon.png'], phoneScreenshots: ['store/android/home.png'] },
    },
    countries: ['US', 'GB'],
    testers: { internal: ['team@googlegroups.com'] },
    oneTimeProducts: {
      coins_100: {
        listings: { 'en-US': { title: '100 coins', description: 'A bag of coins.' } },
        price: { currency: 'USD', amount: '0.99' },
      },
    },
    subscriptions: {
      premium: {
        listings: { 'en-US': { title: 'Premium', description: 'Every feature.' } },
        basePlans: {
          monthly: { period: 'P1M', price: { currency: 'USD', amount: '4.99' }, freeTrial: 'P1W' },
        },
      },
    },
  },
} satisfies LaunchSettings;
```

`releaseType`, `releaseNotes`, `price`, `countries`, `accessibility`, `walletIds`, `euDistribution`, `appEvents`, `customProductPages`, `appClip`, `gameCenter`, `experiments`, `rolloutFraction`, `listing`, `screenshots`, `images`, `testers`, `testflight`, `vendorNumber`, `inAppPurchases`, `subscriptionGroups`, `oneTimeProducts`, and `subscriptions` are optional. Image paths are relative to the top-level `projectPath`, and their order is the store order. `screenshots` keys are Apple placement groups such as `APP_IPHONE_67`, up to 10 files each. `images` keys are Play image types: `phoneScreenshots`, `sevenInchScreenshots`, `tenInchScreenshots`, `tvScreenshots`, `wearScreenshots` (up to 8 each), `icon`, `featureGraphic`, and `tvBanner` (1 each), as PNG or JPEG. `listing` sets only the fields you write; fields you leave out keep their store value. Adding a new Apple locale needs its `appInfo.name`. Omit `rolloutFraction` for a full rollout; omit `releaseNotes` if the listing already has them. `android.dataSafety` is the path of the Data safety CSV that Play Console exports; Play has no read endpoint for it, so every `plan` lists the upload and `sync` sends it again, which is safe. Apple app privacy answers have no API and stay in App Store Connect. `ios.price` is the paid app price: `amount` must be an Apple price tier in `territory`, which becomes the base territory, and Apple sets equal prices elsewhere from today. Play has no API for a paid app price, so set it in Play Console. `launch prices` shows what a price becomes in every region before you write it. `ios.countries` is the full list of three-letter App Store territory codes such as `USA` where the app is on sale; launch takes it off sale everywhere else, including territories Apple adds later. `ios.accessibility` keys are device families (`IPHONE`, `IPAD`, `APPLE_TV`, `APPLE_WATCH`, `MAC`, `VISION`) and the values are the accessibility features the app supports there, such as `supportsVoiceover`; launch publishes every feature you leave out as not supported. A family you leave out keeps its store labels, and Apple cannot remove a published family. `ios.walletIds` has `merchantIds` and `passTypeIds`, each keyed by identifier with its description as the value; launch creates a missing ID and renames a changed one, and never deletes an ID, since passes and payments may still use it. `ios.euDistribution` is for EU alternative distribution: `domains` keys are the team's web distribution domains and the values their reference names, `publicKey` is the app's alternative distribution public key (a public key, not a secret), and `catalogUrl` is the app's marketplace search catalog URL. launch adds a missing domain or key and creates or updates the catalog URL; Apple cannot rename a domain or replace a key, so such a change stops `plan` until you delete the old one in App Store Connect, and launch never deletes either. `ios.appEvents` keys are event reference names. Each event has a `badge` (`LIVE_EVENT`, `PREMIERE`, `CHALLENGE`, `COMPETITION`, `NEW_SEASON`, `MAJOR_UPDATE`, `SPECIAL_EVENT`), a `purpose` (`APPROPRIATE_FOR_ALL_USERS`, `ATTRACT_NEW_USERS`, `KEEP_ACTIVE_USERS_INFORMED`, `BRING_BACK_LAPSED_USERS`), an optional `priority` (`HIGH` or `NORMAL`) and `deepLink`, `territorySchedules` (each with `territories` and the `publishStart`, `eventStart`, and `eventEnd` dates with a time zone, such as `2027-06-01T09:00:00Z`), and `localizations` keyed by locale with `name`, `shortDescription`, and `longDescription`. launch creates a missing event as a draft and sets its text per locale. It changes an event only while it is a draft or rejected, so a change to an event in review, approved, or published stops `plan` until you change it in App Store Connect. launch never deletes an event or a locale. Upload the event card media and submit the event for review in App Store Connect. `ios.customProductPages` keys are page names. Each page has an optional `visible` (`true` or `false`) and `deepLink`, and `localizations` keyed by locale with `promotionalText`; at least one locale is needed. launch creates a missing page with its first version and every locale in one request, and can show or hide a page at any time. It changes the deep link and text only while the page has a version being prepared or rejected, so a change to a page in review or approved stops `plan` until you create a new version in App Store Connect. launch never deletes a page or a locale. Add the page screenshots and previews, and submit the page for review, in App Store Connect. `ios.appClip` is the default App Clip card of the version in `ios.version`: an optional `action` (`OPEN`, `VIEW`, or `PLAY`) and `localizations` keyed by locale with `subtitle`; at least one locale is needed. Apple creates the App Clip when you upload a build that contains it, so `plan` stops until then. launch creates the card for the version when it has none, and changes it only while the version is being prepared or was rejected. launch never deletes a card or a locale. Add the header image, advanced App Clip experiences, and the App Clip review details in App Store Connect. `ios.gameCenter` has `achievements` and `leaderboards`, each keyed by its vendor ID. An achievement has `referenceName`, `points` (a whole number above 0), `showBeforeEarned`, `repeatable`, and `localizations` keyed by locale with `name`, `beforeEarnedDescription`, and `afterEarnedDescription`. A leaderboard has `referenceName`, `defaultFormatter` (such as `INTEGER`), `submissionType` (`BEST_SCORE` or `MOST_RECENT_SCORE`), `scoreSortType` (`ASC` or `DESC`), and `localizations` keyed by locale with `name` and an optional `description`, `formatterSuffix`, and `formatterSuffixSingular`; at least one locale is needed. launch turns Game Center on when it is off, creates a missing achievement or leaderboard with its first version and text, and changes the settings at any time. It changes the text on the newest version while it is being prepared or rejected, and starts a new version when the newest one is live, so a change while Apple reviews a version, or to an archived achievement or leaderboard, stops `plan`. launch never deletes an achievement, leaderboard, or locale. Images, sets, groups, recurring leaderboards, activities, challenges, and the review submission stay in App Store Connect. `ios.experiments` keys are product page test names. Each test has `trafficProportion` (the percent of visitors, 1 to 100, who see a treatment), an optional `started`, and `treatments` keyed by treatment name, each with an optional `appIconName`; at least one treatment is needed. launch creates a missing test with its treatments and changes the traffic share and icons while the test is being prepared, ready for review, or rejected. With `started: true` it starts the test once App Review accepts it. A change to a test in review or running stops `plan`, and launch never deletes a test or a treatment. Treatment screenshots and the review submission stay in App Store Connect. `launch adopt` reads the live store listing, accessibility labels, product page tests, and the declared Wallet IDs and EU distribution domains, and rewrites launch.config.ts with them after one confirmation; the rewrite drops comments, and other settings stay as you wrote them. `android.countries` is the full list of two-letter country codes for the production track. The Play API can read it but not change it, so a difference stops `sync` until you set it in Play Console. `ios.testers` keys are external TestFlight group names and the values are tester emails; launch creates missing groups and adds missing testers but never removes one. `ios.testflight` is used by `launch testflight submit`, which works on the newest processed build of `ios.version` (or the build that matches `ios.buildNumber` with `appVersionSource: 'local'`): `whatToTest` keys are locales, and launch creates or updates each one's notes; `groups` names existing TestFlight groups that get the build. A missing group stops the submit before any change. A build already in beta review is not sent again. Feedback lists the 50 newest screenshots and the 50 newest crash reports. `ios.vendorNumber` is the vendor number from App Store Connect > Payments and Financial Reports; `launch reports` needs it. A sales date of `YYYY-MM-DD`, `YYYY-MM`, or `YYYY` picks a daily, monthly, or yearly summary; finance reports use the Apple fiscal month and every region (`ZZ`). Report columns keep the names Apple sends. `launch reports vitals` reads the daily crash rate, user-perceived crash rate, ANR rate, and user-perceived ANR rate from the Play Developer Reporting API, for the 28 days before the newest day Play has finished counting; dates are in America/Los_Angeles, and the service account needs “View app information (read-only)”. `launch team` and `launch reports` are read only. `ios.inAppPurchases` keys are product IDs, and `type` is `CONSUMABLE`, `NON_CONSUMABLE`, or `NON_RENEWING_SUBSCRIPTION`; Apple cannot change the type of an existing product. launch creates a missing product, sets the name and description per locale, and never deletes a product or a locale. `price.amount` must be one of Apple's price tiers in `price.territory`, which becomes the base territory; Apple sets the other regions from it. `ios.subscriptionGroups` keys are group reference names, and each group's `subscriptions` keys are product IDs. `period` is `ONE_WEEK`, `ONE_MONTH`, `TWO_MONTHS`, `THREE_MONTHS`, `SIX_MONTHS`, or `ONE_YEAR`. A new or changed `price` must be an Apple price tier in `price.territory`; launch sets it there and Apple's equal price in every other territory from today, and current subscribers keep the price they pay. `introductoryOffer.mode` is `FREE_TRIAL`, `PAY_AS_YOU_GO` (with `amount` per period), or `PAY_UP_FRONT` (with `amount` for all `periods`); a free trial sets `amount: null`; launch creates it in every territory. Apple cannot edit an introductory offer, so a changed offer stops `plan` until you delete the old one in App Store Connect. A subscription's `offerCodes` keys are offer names; each offer has the same `mode`, `duration`, `periods`, and `amount` as an introductory offer, plus `customerEligibilities` (`NEW`, `EXISTING`, `EXPIRED`), `offerEligibility` (`STACK_WITH_INTRO_OFFERS` or `REPLACE_INTRO_OFFERS`), and optional `customCodes` keyed by code with a `count` and an optional `expires` date such as `2027-01-31`. launch creates a missing offer in every territory and adds missing custom codes; Apple cannot edit an offer or a custom code, so a change stops `plan` until you turn the old one off in App Store Connect and use a new name or code. One-time-use codes stay in App Store Connect. launch never deletes a group, subscription, locale, or offer. `android.testers` keys are testing tracks and the values are Google Group emails, the full list for that track, so a group you leave out is removed. `android.oneTimeProducts` keys are product IDs; launch creates a missing product and puts its buy option on sale, keeps listing languages you leave out, and never deletes a product. A new or changed `price` is converted by Play into every region and sets the buy option there, so the product becomes available everywhere; other regions are compared only in the same currency. `android.subscriptions` keys are product IDs, and each `basePlans` key is an auto-renewing base plan ID. `period` and `freeTrial` are ISO 8601 durations such as `P1M` and `P1W`; Play cannot change a base plan period, so a changed `period` stops `plan`. launch creates and activates a missing base plan, and adds a missing free trial as the offer `free-trial` for new subscribers. A new or changed `price` is converted by Play into every region for new subscribers only; current subscribers keep the price they pay. launch never edits or deletes an offer, so a changed `freeTrial` stops `plan` until you change it in Play Console, and it never deletes a subscription or a base plan.

Node 24 executes this TypeScript file directly. There is no `jiti`, `tsx`, or schema runtime.

Run `launch init` again to change the file. It shows a menu of parts (project, iOS app, iOS release, Apple key, Android app, Android release, Play key, or adding the other platform), asks only about the parts you pick with your saved answers filled in, and leaves everything else as it was. Press Enter to keep an answer.

## Credentials

Interactive runs store secrets in the macOS keychain:

- `launch:apple` — Apple key ID, issuer ID, and `.p8` private key
- `launch:google:<package>` — Play service account JSON
- `launch:ios:<bundle>:identity` — generated signing identity
- `launch:android:<package>:upload-keystore` — Android upload keystore with its passwords and alias

`init` asks for the path of the `.p8` key and of the service account `.json` file, reads the file, and saves its contents in the keychain. It never stores the path, and it prints the `security find-generic-password` command that shows where the key was saved. To give a key without a file, use the environment variables below.

For CI, use environment variables instead:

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

`launch credentials` manages signing. `certificates create` makes a distribution certificate and an App Store profile and saves their IDs in `.launch`; `profiles create` makes a new profile for the saved certificate. `devices disable` is the only way to retire a device, since Apple cannot delete one. `keystore create` makes an Android upload key with `keytool` and `keystore import <file>` reads an existing one with `LAUNCH_ANDROID_UPLOAD_*` passwords; both refuse to replace a saved keystore, because a new upload key needs a reset in Play Console. `upload` and `share` sign the AAB with the saved keystore; Gradle gets its passwords through `ORG_GRADLE_PROJECT_` environment variables, never the command line. Passwords are never printed: `keystore status` shows only where the keystore is stored, its alias, and its SHA-256 fingerprint.

Secrets are never written to `~/.launch`. `LAUNCH_*` variables are not passed to the tools launch starts, such as Xcode, Gradle, and Expo. Local state in `~/.launch/state.json` relative to `projectPath` contains only signing IDs and the last upload result.

## Dependencies

Runtime dependencies are deliberately small:

- `@clack/prompts` for interactive prompts
- `@googleapis/androidpublisher` for Play

Apple uses `fetch`, `node:crypto`, `node:fs`, and the macOS `security` command. iOS signing uses `openssl` and `xcodebuild`; Android uses the Gradle wrapper.

## Development

Requires Node 24.18+ and pnpm 10.

```bash
pnpm install
pnpm check
pnpm launch --help
```

`pnpm check` runs lint, typecheck, tests, and build. Tests use `node:test` with injected `fetch`, process runners, keychain, and store clients. No live store calls are made in tests.

## Scope

Included:

- Every command above, with `--json` output, read-only `plan`, `status`, and upload dry-run, and exact manual-blocker reporting with official source URLs
- iOS signing, build upload, App Review submission, and phased release through the App Store Connect API
- Android AAB upload, release notes, staged rollout, and track release through the official Google SDK
- Plain config validation with no schema runtime
- macOS keychain and CI `LAUNCH_*` environment variables

Not included:

- Apple promotional offers, MCP, cloud builds, provider registry
- Backwards compatibility with the 0.x CLI: 1.0 is a full rebuild with a new command set
- Windows/Linux keychain support; use environment variables there

The 0.x CLI stays on npm as `launch-store@0.33.2` and in git as the `v0.33.2` tag.
