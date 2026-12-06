# AGENTS.md

Working rules for this rebuild branch. Usage is in `README.md`.

## Product shape

- The CLI starts with four commands: `init`, `doctor`, `ship`, `status`.
- Approved growth adds narrow roots `rollout`, `testflight`, `listing`, and `catalog`, one workflow family each. Do not add a root per endpoint.
- `ship` owns the release path. Do not split it back into build/release steps.
- Minimize store UI. Automate every App Store Connect or Play step the APIs support.
- Keep the dependency surface small: `@clack/prompts` and `@googleapis/androidpublisher` only.

## Layout

```text
src/
  apple/               App Store Connect client, upload, signing
  cli/                 argv parser, prompts, and one file per command
  build.ts             xcodebuild and Gradle
  command-runner.ts    runs external tools
  doctor.ts            setup checks for tools, folders, and stores
  google-play.ts       Play SDK adapter
  keychain.ts          credentials in the macOS keychain
  launch-history.ts    non-secret local history (.launch/state.json)
  launch-settings.ts   launch.config.ts types and validation
  live-status.ts       live store status
  manual-blockers.ts   store steps the APIs cannot do
  rollout.ts           hold, resume, and schedule rollouts
  ship.ts              orchestration
  unknown-fields.ts    reads fields from unknown JSON
  index.ts             public barrel
```

Keep files flat where they are. Do not add Effect, Commander, provider registries, generated API mirrors, or a command per store feature.

## Conventions

- Runtime code uses native `fetch`, `node:crypto`, `node:fs`, and injected process runners.
- Secrets go in the macOS keychain or `LAUNCH_*` environment variables. Never write secrets to `.launch`, logs, tests, or the repo.
- Non-TTY never hangs: require `--yes` or explicit flags.
- Tests are colocated `*.test.ts` files using `node:test`; inject `fetch`, runners, keychain, and clients.
- Public behavior is exported from `src/index.ts`; internal modules import files directly with `.ts` extensions.
- Comments explain hidden intent only.
- Biome is the only linter. The Grit plugins in `biome-plugins/` run through `pnpm lint`; there is no ESLint.
- This branch intentionally has no Turbo and no checked-in `.claude` state. Those are explicit exceptions to the personal rules.

## Gate

```bash
pnpm check
```

All four steps must pass: lint, typecheck, `node --test`, and build. Do not merge to `main` from this branch without review.
