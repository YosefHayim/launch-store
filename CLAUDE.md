# launch-store

A CLI that builds, signs, uploads and submits iOS and Android apps. TypeScript that Node runs directly, two runtime dependencies.

## The gate

- `pnpm check` runs lint, types, tests and the build. It must pass before every push, and the pre-push hook runs it.
- `pnpm launch <command>` runs the CLI from the source.
- Tests never contact a store or open the real keychain. Use the fakes below.

## Folders in `src/`

| Folder | Holds |
|---|---|
| `cli/` | One file per command: reads the flags, asks, prints |
| `cli/init/` | The questions of `launch init` |
| `cli/credentials/` | `launch credentials`: certificates, profiles, devices and the Android keystore |
| `settings/` | Reads, checks and writes `launch.config.ts` |
| `store-sync/` | `plan`, `sync`, `adopt` and `snapshot` across all store surfaces |
| `apple/` | App Store Connect, one file or folder per surface, plus the five folders below |
| `apple/connection/` | Requests to Apple, its answers, translated texts and file uploads in parts |
| `apple/signing/` | Certificates, profiles and devices |
| `apple/versions/` | App Store versions, the app info, review and phased release |
| `apple/builds/` | Uploads a build, finds it, and says why Apple refused it |
| `apple/testflight/` | Testers, groups, feedback and beta review |
| `google-play/` | Google Play, one file or folder per surface |
| `release/` | Build, sign, upload, submit, roll out |
| `preflight/` | `doctor` checks and the steps a person must do by hand |
| `migrate/` | Reads EAS and fastlane setups |

## Need X? Use Y

Look here before you write a new helper.

| Need | Use | From |
|---|---|---|
| Read a settings block and refuse typos | `requireKnownFields` | `unknown-fields.ts` |
| Read a value from outside: text, lists, choices, numbers | `requireString`, `requireStringList`, `requireChoice`, `requireWholeNumber` | `unknown-fields.ts` |
| Read a full list from Apple, page after page | `listAllAppleResources` | `apple/connection/client.ts` |
| Read one thing Apple may not have (404 becomes null) | `findAppleResource` | `apple/connection/client.ts` |
| Look up Apple's answers by locale, name or another field | `mapByAttribute` | `apple/connection/documents.ts` |
| Add or update one translated text at Apple | `saveAppleLocalization` | `apple/connection/localizations.ts` |
| Send a file to Apple, such as an IPA or a screenshot | `putUploadParts` | `apple/connection/part-upload.ts` |
| Apple prices: did it change, which tier, does it count today | `priceRules` | `apple/price-rules.ts` |
| Know if an App Store version can still change | `EDITABLE_APP_VERSION_STATES` | `apple/versions/app-versions.ts` |
| Plan or change what belongs to one App Store version | `listVersionEditBlockers`, `getVersionIdToEdit` | `apple/versions/editing.ts` |
| Price points and offer terms of a subscription | `findPricePointId`, `createOfferTermsLabel` | `apple/subscription-pricing.ts` |
| Ask before a store changes, with `--yes` | `confirmChange` | `confirm-change.ts` |
| Change a settings file the user already has | `rewriteSettingsFile` | `settings/settings-file.ts` |
| Read a store key from the environment or the keychain | `loadAppleCredentials`, `loadGoogleCredentials` | `store-credentials.ts` |
| Sign in to a store in a release command | `openAppleClient`, `openPlayClient` | `release/sign-in.ts` |
| Read or change a Google Play release, listing, image or tester list | `playEdits.open`, `playEdits.publish` | `google-play/client.ts` |
| Give a new Google Play client its edit calls | `createPlayEditCalls` | `google-play/client.ts` |
| Keep a signing certificate for the next upload | `rememberIosSigning` | `release/launch-history.ts` |
| End a command, as text or as `--json` | return a `CommandReport` through `runReportedCommand` | `cli/command-report.ts` |
| Print a step the user does by hand, with its page | `printManualSteps` | `cli/ui.ts` |
| Read a `--platform` flag that is required | `requirePlatformFlag` | `cli/command-arguments.ts` |
| Turn another tool's setup into launch settings | `createMigratedSettings` | `migrate/migrated-setup.ts` |
| Read store surfaces without two open Google Play edits | `readSurfaces` | `store-sync/surface-reads.ts` |
| Read names and quoted text from Ruby lines | `listWords`, `isName`, `readQuotedText` | `migrate/setup-words.ts` |
| Name the keys of a `.env` file, never a line of a secret | `readEnvironmentNames` | `migrate/environment-names.ts` |
| Check the characters of a text, without a regular expression | `hasOnlyCharacters`, `removeLeadingCharacters` | `character-checks.ts` |
| Test: stores that `plan`, `sync` and `adopt` read | `createFakeStoreAccess` | `store-sync/store-access.fake.ts` |
| Test: the demo app | `DEMO_PROJECT`, `DEMO_IOS_APP`, `DEMO_ANDROID_APP` | `settings/demo-app.fake.ts` |
| Test: replies from Apple | `createDemoAppStore`, `createFakeAppleFetch`, `createAppleReply` | `apple/connection/apple-api.fake.ts` |
| Test: releases on Google Play | `createFakePlayClient` | `google-play/play-edit.fake.ts` |
| Test: a terminal that answers | `createQuietUi` | `cli/ui.fake.ts` |
| Test: a project folder with a settings file | `createProjectFolder`, `saveSettingsFile` | `cli/settings-folder.fake.ts` |
| Test: a keychain | `createMemoryKeychain` | `keychain.fake.ts` |

## Rules

- A new setting goes in the interface and in the list of names under it, such as `IOS_SETTING_NAMES`. A name missing from the list is refused.
- An optional setting with a wrong value is an error, never "not set": that could clear what is live in the store.
- Never print a key, a password or a token. Name the variable instead.
- No regular expressions in new code. The shipped code has none; some tests and `keychain.fake.ts` still do. Biome has no rule for this, so check it yourself.
- Only `release/sign-in.ts` and `store-sync/store-surface.ts` create Google Play clients or load the Google key. Biome refuses it elsewhere: list a new client in `biome.json` too.
- Every question before a change has a test that "no" changes nothing.
- A command that stops halfway must be safe to run again.
- `src/index.ts` is what npm users get. Each name there is a promise, so add one only when a settings file needs it.
