# launch-store

**Uploading your app is only half of a release. launch does the other half too.**

[![npm](https://img.shields.io/npm/v/launch-store)](https://www.npmjs.com/package/launch-store) [![MIT license](https://img.shields.io/badge/license-MIT-blue)](#license)

You finish a feature in your React Native or Expo app and run your build tool. The build reaches TestFlight, and your tool says it is done.

The rest is still yours. You open App Store Connect, create the version, attach the build, paste the text, replace the screenshots and send it to review. You open Play Console and do it again with different field names. Next month you raise the subscription from $4.99 to $5.99, and you do that twice too.

launch keeps all of it in one file next to your code, for both stores:

```ts
ios: {
  version: '1.3.0',
  listing: { 'en-US': { appInfo: { name: 'Demo', subtitle: 'Calm puzzles' } } },
  subscriptionGroups: {
    Premium: { subscriptions: { premium_monthly: { price: { territory: 'USA', amount: '5.99' } /* ... */ } } },
  },
},
android: {
  version: '1.3.0',
  rolloutFraction: 0.1,
  subscriptions: {
    premium: { basePlans: { monthly: { price: { currency: 'USD', amount: '5.99' } /* ... */ } } },
  },
},
```

Before anything reaches a store, you see what will change:

```
$ launch plan

◇  apple storeListing en-US.subtitle: Puzzles → Calm puzzles
◇  apple screenshots: up to date
◇  apple subscriptions premium_monthly.price: 4.99 USA → 5.99 USA
◇  google subscriptions premium.monthly.price: 4.99 USD → 5.99 USD
◇  google countries: up to date
└  Dry run: no store changes were made.
```

`launch sync` asks once, then applies that plan. A new price also updates the other countries, and `launch prices 5.99 USA --platform ios` shows you each one first.

## A release, start to finish

```bash
launch upload    # build, sign, send to TestFlight and the Play internal track
launch sync      # listing, screenshots, prices, products, testers
launch submit    # send iOS to App Review, promote Android to production or the track you chose
launch rollout hold --platform android   # something is wrong? stop the rollout
```

It runs on your Mac with your own store keys. You don't need a launch account, wait in a build queue or pay per build.

## Which tool should you use?

Checked on 30 December 2026 in each tool's own documentation, linked in the table.

| | launch | [EAS](https://docs.expo.dev/submit/introduction/) | [fastlane](https://docs.fastlane.tools/) | [asc](https://github.com/rorkai/App-Store-Connect-CLI) |
| --- | --- | --- | --- | --- |
| Builds | On your Mac | In the cloud, or [on your Mac with an Expo login](https://docs.expo.dev/build-reference/local-builds/) | On your Mac | Mac, Linux or Xcode Cloud, Apple apps only |
| Sends iOS to App Review | Yes | [No, you do it in App Store Connect](https://docs.expo.dev/submit/ios/) | Yes | Yes |
| Store text | Both stores | [Apple only, in beta](https://docs.expo.dev/eas/metadata/) | Both stores | Apple only |
| Screenshots | Both stores | No | Both stores | Apple only |
| Subscriptions and in-app products | Both stores | Not in EAS Submit or Metadata | Not in [deliver](https://docs.fastlane.tools/actions/deliver/) or [supply](https://docs.fastlane.tools/actions/supply/) | Apple only |
| You write | One typed file | JSON files | Ruby lanes and text folders | Commands and JSON files |
| Price | Free | [Free for up to 15 Android and 15 iOS builds, then paid](https://expo.dev/pricing) | Free | Free |

**Use EAS** if you have no Mac, or want builds to run in the cloud. **Use fastlane** if you need custom steps or one of its many plugins. **Use asc** if you only ship to Apple.

**Use launch** if you ship a React Native or Expo app to both stores, and you are tired of keeping two store websites in step by hand.

Already on EAS or fastlane? `launch migrate eas` or `launch migrate fastlane` reads your setup, writes `launch.config.ts`, and lists what it could not move. Your old files stay as they are.

## Start

You need [Node.js](https://nodejs.org/) 24.18 or newer. iOS needs a Mac with Xcode. Android uses your app's own Gradle wrapper.

```bash
npm install -g launch-store
cd your-app
launch init      # asks a few questions, saves your keys, writes launch.config.ts
launch doctor    # names every step that is still missing
launch upload --dry-run
launch upload
```

### What you still do by hand, once

The official Apple and Google APIs don't cover these:

1. **App Store Connect:** create an App Manager API key under **Users and Access → Integrations** and download its `.p8` file. Create the app record. Accept the agreements and fill in tax and banking. Answer the App Privacy and export compliance questions.
2. **Play Console:** create the app, turn on Play App Signing and upload the first build. Give a service account Android Publisher access and download its `.json` key. To sell anything, add a payments profile.

`launch status --readiness` lists these steps, each with a link to the official page. When a later step has no API either, launch tells you where to do it.

## Safety and limits

- **It asks first.** Uploading, submitting, changing a price or revoking a certificate all need your yes. `plan` and `doctor` only read.
- **Undo is limited.** `launch snapshot restore` puts back the Apple listing text, accessibility labels, product page tests, Wallet IDs and EU distribution domains. Prices, screenshots and Google Play changes can't be put back, so read the plan.
- **Your keys stay in your macOS keychain.** Xcode, Gradle and Expo never see your store keys, and launch has no server to send them to.
- **Two dependencies.** Google's official Play client and the library that draws the prompts. Releases are published to npm with provenance.
- **It works in CI and with coding agents.** Use `--yes`, `--json` and environment variables instead of prompts.

## Documentation

- [Every command and flag](docs/commands.md), with CI variables and what each store can't do
- [Every setting](docs/settings.md), with a full example

Not included: cloud builds, over-the-air updates, Apple promotional offers, and a keychain on Windows or Linux (use environment variables there). There is no MCP server; agents use `--json`.

Coming from 0.x? The commands are different, so run `launch init` again. The old version stays on npm as `launch-store@0.33.2`.

## Help

Run `launch doctor` first. If it doesn't explain the problem, or a store step is missing, [open an issue](https://github.com/YosefHayim/launch-store/issues).

To work on launch itself, use Node.js 24.18 and pnpm 10: `pnpm install`, then `pnpm check`. `pnpm launch --help` runs your copy. The tests use stand-in stores, so they never touch a real one.

## License

MIT. A community project, not affiliated with, authorized or endorsed by Apple or Google.
