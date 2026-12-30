# launch.config.ts settings

`launch init` writes `launch.config.ts`, and you can edit it by hand. `launch plan` shows what the file would change in the stores, and `launch sync` applies it. This page lists every setting. Back to the [README](../README.md).

The file imports only a type, so it runs when `launch-store` is installed globally and not in the project. Node 24 runs this TypeScript file directly. There is no `jiti`, `tsx`, or schema runtime.

A setting launch does not know, such as the typo `rolloutFractoin`, stops every command that reads the file, and the message lists the names it may use. `launch init` then offers to start over with a new file; say no to keep yours and fix it by hand. `launch init` and `launch adopt` rewrite the whole file when they change it, so comments and formatting are lost; both warn you and ask first.

## Full example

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

## General

These settings are required. Every other one is optional.

| Setting | What it is |
| --- | --- |
| `name`, `ios.name`, `android.name` | The app name, at the top and in each app block. |
| `projectPath`, `ios.projectPath`, `android.projectPath` | The app folder, seen from the folder where you run launch, at the top and in each app block. |
| `ios.bundleId` | The bundle ID, such as `com.example.demo`. |
| `ios.version`, `android.version` | The version users see. You raise it by hand. |
| `ios.buildNumber`, `android.versionCode` | The lowest number an upload may use. See `appVersionSource`. |
| `ios.scheme` | The Xcode scheme to build. |
| `android.packageName` | The package name, such as `com.example.demo`. |
| `android.track` | The Play track `launch submit` promotes to, such as `production`. |

`appVersionSource` is `'remote'` (the default: launch takes the next free number from the stores) or `'local'` (launch uses the numbers as written). `ios.releaseType` is `'afterApproval'` (the default) or `'manual'`, which waits for `launch release`. `android.rolloutFraction` is a share between 0 and 1, such as `0.1` for 10%.

Image paths are relative to the top-level `projectPath`, and their order is the store order. `screenshots` keys are Apple placement groups such as `APP_IPHONE_67`, up to 10 files each. `images` keys are Play image types: `phoneScreenshots`, `sevenInchScreenshots`, `tenInchScreenshots`, `tvScreenshots`, `wearScreenshots` (up to 8 each), `icon`, `featureGraphic`, and `tvBanner` (1 each), as PNG or JPEG. `listing` sets only the fields you write; fields you leave out keep their store value. Adding a new Apple locale needs its `appInfo.name`. Omit `rolloutFraction` for a full rollout; omit `releaseNotes` if the listing already has them.

## App Store

### `ios.submissionDetails`

`ios.submissionDetails` holds what App Review asks for. Each part is optional:

```ts
submissionDetails: {
  ageRating: { violenceCartoonOrFantasy: 'NONE', gambling: false },
  categories: { primary: 'GAMES', primarySubcategories: ['GAMES_PUZZLE'], secondary: 'LIFESTYLE' },
  reviewContact: { firstName: 'Dana', lastName: 'Levi', phone: '+1 555 0100', email: 'dana@example.com' },
  demoAccount: { required: true, name: 'reviewer@example.com' },
  reviewNotes: 'Tap Skip on the first screen.',
},
```

- `ageRating` keys are Apple's age rating questions.
  - `true` or `false`: `advertising`, `ageAssurance`, `datingAndRelationships`, `gambling`, `healthOrWellnessTopics`, `lootBox`, `messagingAndChat`, `parentalControls`, `sharedLocation`, `socialMedia`, `socialMediaAgeRestricted`, `unrestrictedWebAccess`, `userGeneratedContent`.
  - `NONE`, `INFREQUENT_OR_MILD`, `FREQUENT_OR_INTENSE`, `INFREQUENT`, or `FREQUENT`: `alcoholTobaccoOrDrugUseOrReferences`, `contests`, `gamblingSimulated`, `gunsOrOtherWeapons`, `horrorOrFearThemes`, `matureOrSuggestiveThemes`, `medicalOrTreatmentInformation`, `profanityOrCrudeHumor`, `sexualContentGraphicAndNudity`, `sexualContentOrNudity`, `violenceCartoonOrFantasy`, `violenceRealistic`, `violenceRealisticProlongedGraphicOrSadistic`.
  - `kidsAgeBand`: `FIVE_AND_UNDER`, `SIX_TO_EIGHT`, or `NINE_TO_ELEVEN`.
  - `ageRatingOverrideV2`: `NONE`, `NINE_PLUS`, `THIRTEEN_PLUS`, `SIXTEEN_PLUS`, `EIGHTEEN_PLUS`, or `UNRATED`.
  - `koreaAgeRatingOverride`: `NONE`, `ALL`, `TWELVE_PLUS`, `FIFTEEN_PLUS`, or `NINETEEN_PLUS`.
  - `developerAgeRatingInfoUrl` is a web address, and `gracRatingClassificationNumber` is the Korean rating number.
- `categories` needs `primary`. Each category can have up to two subcategories. This part replaces all category slots in the store, so a slot you leave out is cleared.
- `reviewContact` needs all four fields.
- `demoAccount` is the account Apple signs in with. With `required: true`, launch also sends the password. It never goes in this file: set `LAUNCH_APPLE_DEMO_ACCOUNT_PASSWORD`, or save it in the keychain with `security add-generic-password -s launch -a "apple:demo-account-password:<bundle ID>" -w`, which asks for it.

### `ios.listing`

`ios.listing` keys are locales. `appInfo` has `name`, `subtitle`, `privacyPolicyUrl`, and `privacyChoicesUrl`; `appStoreVersion` has `description`, `keywords`, `promotionalText`, `marketingUrl`, `supportUrl`, and `whatsNew`.

### `ios.price`

`ios.price` is the paid app price: `amount` must be an Apple price tier in `territory`, which becomes the base territory, and Apple sets equal prices elsewhere from today. Play has no API for a paid app price, so set it in Play Console. `launch prices` shows what a price becomes in every region before you write it.

### `ios.countries`

`ios.countries` is the full list of three-letter App Store territory codes such as `USA` where the app is on sale; launch takes it off sale everywhere else, including territories Apple adds later.

### `ios.accessibility`

`ios.accessibility` keys are device families (`IPHONE`, `IPAD`, `APPLE_TV`, `APPLE_WATCH`, `MAC`, `VISION`) and the values are the accessibility features the app supports there, such as `supportsVoiceover`; launch publishes every feature you leave out as not supported. A family you leave out keeps its store labels, and Apple cannot remove a published family.

### `ios.walletIds`

`ios.walletIds` has `merchantIds` and `passTypeIds`, each keyed by identifier with its description as the value; launch creates a missing ID and renames a changed one, and never deletes an ID, since passes and payments may still use it.

### `ios.euDistribution`

`ios.euDistribution` is for EU alternative distribution: `domains` keys are the team's web distribution domains and the values their reference names, `publicKey` is the app's alternative distribution public key (a public key, not a secret), and `catalogUrl` is the app's marketplace search catalog URL. launch adds a missing domain or key and creates or updates the catalog URL; Apple cannot rename a domain or replace a key, so such a change stops `plan` until you delete the old one in App Store Connect, and launch never deletes either.

### `ios.appEvents`

`ios.appEvents` keys are event reference names. Each event has a `badge` (`LIVE_EVENT`, `PREMIERE`, `CHALLENGE`, `COMPETITION`, `NEW_SEASON`, `MAJOR_UPDATE`, `SPECIAL_EVENT`), a `purpose` (`APPROPRIATE_FOR_ALL_USERS`, `ATTRACT_NEW_USERS`, `KEEP_ACTIVE_USERS_INFORMED`, `BRING_BACK_LAPSED_USERS`), an optional `priority` (`HIGH` or `NORMAL`) and `deepLink`, `territorySchedules` (each with `territories` and the `publishStart`, `eventStart`, and `eventEnd` dates with a time zone, such as `2027-06-01T09:00:00Z`), and `localizations` keyed by locale with `name`, `shortDescription`, and `longDescription`. launch creates a missing event as a draft and sets its text per locale. It changes an event only while it is a draft or rejected, so a change to an event in review, approved, or published stops `plan` until you change it in App Store Connect. launch never deletes an event or a locale. Upload the event card media and submit the event for review in App Store Connect.

### `ios.customProductPages`

`ios.customProductPages` keys are page names. Each page has an optional `visible` (`true` or `false`) and `deepLink`, and `localizations` keyed by locale with `promotionalText`; at least one locale is needed. launch creates a missing page with its first version and every locale in one request, and can show or hide a page at any time. It changes the deep link and text only while the page has a version being prepared or rejected, so a change to a page in review or approved stops `plan` until you create a new version in App Store Connect. launch never deletes a page or a locale. Add the page screenshots and previews, and submit the page for review, in App Store Connect.

### `ios.appClip`

`ios.appClip` is the default App Clip card of the version in `ios.version`: an optional `action` (`OPEN`, `VIEW`, or `PLAY`) and `localizations` keyed by locale with `subtitle`; at least one locale is needed. Apple creates the App Clip when you upload a build that contains it, so `plan` stops until then. launch creates the card for the version when it has none, and changes it only while the version is being prepared or was rejected. launch never deletes a card or a locale. Add the header image, advanced App Clip experiences, and the App Clip review details in App Store Connect.

### `ios.gameCenter`

`ios.gameCenter` has `achievements` and `leaderboards`, each keyed by its vendor ID. An achievement has `referenceName`, `points` (a whole number above 0), `showBeforeEarned`, `repeatable`, and `localizations` keyed by locale with `name`, `beforeEarnedDescription`, and `afterEarnedDescription`. A leaderboard has `referenceName`, `defaultFormatter` (such as `INTEGER`), `submissionType` (`BEST_SCORE` or `MOST_RECENT_SCORE`), `scoreSortType` (`ASC` or `DESC`), and `localizations` keyed by locale with `name` and an optional `description`, `formatterSuffix`, and `formatterSuffixSingular`; at least one locale is needed. launch turns Game Center on when it is off, creates a missing achievement or leaderboard with its first version and text, and changes the settings at any time. It changes the text on the newest version while it is being prepared or rejected, and starts a new version when the newest one is live, so a change while Apple reviews a version, or to an archived achievement or leaderboard, stops `plan`. launch never deletes an achievement, leaderboard, or locale. Images, sets, groups, recurring leaderboards, activities, challenges, and the review submission stay in App Store Connect.

### `ios.experiments`

`ios.experiments` keys are product page test names. Each test has `trafficProportion` (the percent of visitors, 1 to 100, who see a treatment), an optional `started`, and `treatments` keyed by treatment name, each with an optional `appIconName`; at least one treatment is needed. launch creates a missing test with its treatments and changes the traffic share and icons while the test is being prepared, ready for review, or rejected. With `started: true` it starts the test once App Review accepts it. A change to a test in review or running stops `plan`, and launch never deletes a test or a treatment. Treatment screenshots and the review submission stay in App Store Connect.

### `ios.testers`

`ios.testers` keys are external TestFlight group names and the values are tester emails; launch creates missing groups and adds missing testers but never removes one.

### `ios.testflight`

`ios.testflight` is used by `launch testflight submit`, which works on the newest processed build of `ios.version` (or the build that matches `ios.buildNumber` with `appVersionSource: 'local'`): `whatToTest` keys are locales, and launch creates or updates each one's notes; `groups` names existing TestFlight groups that get the build. A missing group stops the submit before any change. A build already in beta review is not sent again. Feedback lists the 50 newest screenshots and the 50 newest crash reports.

### `ios.vendorNumber`

`ios.vendorNumber` is the vendor number from App Store Connect > Payments and Financial Reports; `launch reports` needs it. A sales date of `YYYY-MM-DD`, `YYYY-MM`, or `YYYY` picks a daily, monthly, or yearly summary; finance reports use the Apple fiscal month and every region (`ZZ`). Report columns keep the names Apple sends.

### `ios.inAppPurchases`

`ios.inAppPurchases` keys are product IDs, and `type` is `CONSUMABLE`, `NON_CONSUMABLE`, or `NON_RENEWING_SUBSCRIPTION`; Apple cannot change the type of an existing product. launch creates a missing product, sets the name and description per locale, and never deletes a product or a locale. `price.amount` must be one of Apple's price tiers in `price.territory`, which becomes the base territory; Apple sets the other regions from it.

### `ios.subscriptionGroups`

`ios.subscriptionGroups` keys are group reference names, and each group's `subscriptions` keys are product IDs. `period` is `ONE_WEEK`, `ONE_MONTH`, `TWO_MONTHS`, `THREE_MONTHS`, `SIX_MONTHS`, or `ONE_YEAR`. A new or changed `price` must be an Apple price tier in `price.territory`; launch sets it there and Apple's equal price in every other territory from today, and current subscribers keep the price they pay. `introductoryOffer.mode` is `FREE_TRIAL`, `PAY_AS_YOU_GO` (with `amount` per period), or `PAY_UP_FRONT` (with `amount` for all `periods`); a free trial sets `amount: null`; launch creates it in every territory. Apple cannot edit an introductory offer, so a changed offer stops `plan` until you delete the old one in App Store Connect. A subscription's `offerCodes` keys are offer names; each offer has the same `mode`, `duration`, `periods`, and `amount` as an introductory offer, plus `customerEligibilities` (`NEW`, `EXISTING`, `EXPIRED`), `offerEligibility` (`STACK_WITH_INTRO_OFFERS` or `REPLACE_INTRO_OFFERS`), and optional `customCodes` keyed by code with a `count` and an optional `expires` date such as `2027-01-31`. launch creates a missing offer in every territory and adds missing custom codes; Apple cannot edit an offer or a custom code, so a change stops `plan` until you turn the old one off in App Store Connect and use a new name or code. One-time-use codes stay in App Store Connect. launch never deletes a group, subscription, locale, or offer.

## Google Play

### `android.dataSafety`

`android.dataSafety` is the path of the Data safety CSV that Play Console exports; Play has no read endpoint for it, so every `plan` lists the upload and `sync` sends it again, which is safe. Apple app privacy answers have no API and stay in App Store Connect.

### `android.countries`

`android.countries` is the full list of two-letter country codes for the production track. The Play API can read it but not change it, so a difference stops `sync` until you set it in Play Console.

### `android.testers`

`android.testers` keys are testing tracks and the values are Google Group emails, the full list for that track, so a group you leave out is removed.

### `android.oneTimeProducts`

`android.oneTimeProducts` keys are product IDs; launch creates a missing product and puts its buy option on sale, keeps listing languages you leave out, and never deletes a product. A new or changed `price` is converted by Play into every region and sets the buy option there, so the product becomes available everywhere; other regions are compared only in the same currency.

### `android.subscriptions`

`android.subscriptions` keys are product IDs, and each `basePlans` key is an auto-renewing base plan ID. `period` and `freeTrial` are ISO 8601 durations such as `P1M` and `P1W`; Play cannot change a base plan period, so a changed `period` stops `plan`. launch creates and activates a missing base plan, and adds a missing free trial as the offer `free-trial` for new subscribers. A new or changed `price` is converted by Play into every region for new subscribers only; current subscribers keep the price they pay. launch never edits or deletes an offer, so a changed `freeTrial` stops `plan` until you change it in Play Console, and it never deletes a subscription or a base plan.
