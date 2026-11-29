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
  apple/     ASC client, upload, signing, doctor checks
  cli/       argv parser, prompts, and four command files
  google/    Play SDK adapter
  build.ts   xcodebuild and Gradle
  ship.ts    orchestration
  config.ts  plain config validation
  state.ts   non-secret local state
  index.ts   public barrel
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
