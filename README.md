# launch-store

A minimal interactive CLI for shipping React Native / Expo apps. It builds, signs, uploads, and submits iOS and Android releases. The goal is simple: the builder does the minimum possible time in Apple Developer and Google Play.

This is a full rebuild on `rebuild/minimal-apple-cli`. It is not merged yet.

## Commands

```bash
launch init     # write launch.config.ts, save credentials in the macOS keychain
launch doctor   # check tools, credentials, and store prerequisites
launch ship     # build, sign, upload, wait, attach, and submit
launch status   # show the last ship
```

`ship` is the product. It does not ask you to run `build` and then `release`; one command takes a release from source to review/track.

Flags:

```bash
launch ship --platform ios
launch ship --platform android
launch ship --yes              # non-interactive / CI
launch doctor --config ./apps/demo/launch.config.ts
launch doctor --json
launch status --json
launch status --live --json    # query live Apple/Play state; no release side effects
launch status --readiness --json
```

`--json` emits `{ "schemaVersion": 1, ... }`. Exit codes are `0` for success, `1` for runtime or preflight failure, and `2` for usage errors. `--live` opens a transient Play edit for the read but never validates or commits it.

Approved next roots, added one workflow family at a time: `rollout`, `testflight`, `listing`, and `catalog`. There is no root per store endpoint.

## What still needs the store UI

Three one-time Apple steps cannot be automated away with an App Store Connect API key:

1. Create an **App Manager** API key in Users and Access → Integrations and download its `.p8`.
2. Create the App Store app record and connect its bundle ID. There is no `POST /v1/apps`.
3. Accept agreements, tax, and banking.

After that, `launch ship` automates bundle ID creation, signing certificate creation, App Store provisioning profile creation, Xcode build/export, IPA upload, build-processing wait, version creation/attachment, release timing, and App Review submission. By default iOS versions are set to release automatically after approval; set `ios.releaseType` to `'manual'` if you want to press the final release button yourself.

Android needs a Play service account with Android Publisher access. `init` stores it in the macOS keychain. `launch ship` opens a Play edit, uploads the AAB, updates the track, validates the edit, and commits it. Play release notes, staged rollouts, and a safe “error if changes are already in review” commit policy are config-driven.

## Config

Run `launch init`, or write `launch.config.ts` yourself:

```ts
import { defineConfig } from 'launch-store';

export default defineConfig({
  name: 'Demo',
  projectPath: '.',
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
    releaseNotes: { 'en-US': 'Faster startup.' },
    rolloutFraction: 0.1,
  },
});
```

`releaseType`, `releaseNotes`, and `rolloutFraction` are optional. Omit `rolloutFraction` for a full rollout; omit `releaseNotes` if the listing already has them.

Node 24 executes this TypeScript file directly. There is no `jiti`, `tsx`, or schema runtime.

## Credentials

Interactive runs store secrets in the macOS keychain:

- `launch:apple` — Apple key ID, issuer ID, and `.p8` private key
- `launch:google:<package>` — Play service account JSON
- `launch:ios:<bundle>:identity` — generated signing identity

For CI, use environment variables instead:

```bash
LAUNCH_APPLE_KEY_ID=...
LAUNCH_APPLE_ISSUER_ID=...
LAUNCH_APPLE_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----..."
LAUNCH_GOOGLE_SERVICE_ACCOUNT='{"client_email":"...","private_key":"..."}'
```

Secrets are never written to `~/.launch`. Local state in `~/.launch/state.json` relative to `projectPath` contains only signing IDs and the last ship result.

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

## Scope of this rebuild

Included:

- Four stable commands: `init`, `doctor`, `ship`, `status`
- `--json` output, live read-only status, and exact manual-blocker reporting
- iOS signing through the App Store Connect API
- iOS build upload, automatic release timing, and App Review submission
- Android AAB upload, release notes, staged rollout, and track release through the official Google SDK
- Plain config validation with no schema runtime
- macOS keychain and CI environment variables

Not included:

- Game Center, subscriptions, offers, reports, screenshots, MCP, cloud builds, EAS migration, provider registry
- Backwards compatibility with the old 60-command CLI
- Windows/Linux keychain support; use environment variables there

The old tree remains on `main` and can be tagged separately if needed.
