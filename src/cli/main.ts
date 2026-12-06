#!/usr/bin/env node

// A small command tree. No Commander; errors map to exit codes 1 and 2.

import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

import type { Platform } from '../launch-settings.ts';
import { readJson, readObject, readText } from '../unknown-fields.ts';
import { runDoctorCommand } from './doctor.ts';
import { runInit } from './init.ts';
import { type RolloutAction, runRolloutCommand } from './rollout.ts';
import { runShipCommand } from './ship.ts';
import { runStatusCommand } from './status.ts';
import { createCliUi, type CliUi } from './ui.ts';

export interface CliDependencies {
  ui?: CliUi;
  out?: (message: string) => void;
}

function usageError(message: string): Error {
  return Object.assign(new Error(message), { usage: true });
}

function isUsageError(error: unknown): boolean {
  return error instanceof Error && 'usage' in error && error.usage == true;
}

interface Flags {
  config?: string;
  platform?: Platform;
  versionCode?: string;
  yes: boolean;
  json: boolean;
  live: boolean;
  readiness: boolean;
  dryRun: boolean;
}

type Command = 'init' | 'doctor' | 'ship' | 'status' | 'rollout';

export async function runCli(
  argv: readonly string[],
  dependencies: CliDependencies = {},
): Promise<void> {
  const out = dependencies.out ?? console.log;
  const ui = dependencies.ui ?? createCliUi();
  // The first token is the command; everything after it is flags.
  const command = argv[0];

  if (command == null) {
    out(help());

    return;
  }

  const helpRequested = ['--help', '-h', 'help'].includes(command);

  if (helpRequested) {
    out(help());

    return;
  }

  const versionRequested = ['--version', '-v', 'version'].includes(command);

  if (versionRequested) {
    out(readVersion());

    return;
  }

  const commandKnown = isCommand(command);

  if (!commandKnown) {
    throw usageError(`Unknown command ${command}.`);
  }

  const rolloutAction = command == 'rollout' ? readRolloutAction(argv[1]) : null;
  const flagStart = command == 'rollout' ? 2 : 1;
  const flags = parseFlags(argv.slice(flagStart));
  validateFlags(command, rolloutAction, flags);
  const initRequested = command == 'init';

  if (initRequested) {
    await runInit({ ui });

    return;
  }

  const doctorRequested = command == 'doctor';

  if (doctorRequested) {
    await runDoctorCommand({
      ui,
      out,
      json: flags.json,
      ...(flags.config == null ? {} : { configPath: flags.config }),
    });

    return;
  }

  const shipRequested = command == 'ship';

  if (shipRequested) {
    await runShipCommand({
      ui,
      yes: flags.yes,
      dryRun: flags.dryRun,
      ...(flags.config == null ? {} : { configPath: flags.config }),
      ...(flags.platform == null ? {} : { platform: flags.platform }),
    });

    return;
  }

  if (command == 'rollout' && rolloutAction != null) {
    await runRolloutCommand({
      ui,
      out,
      action: rolloutAction,
      yes: flags.yes,
      json: flags.json,
      ...(flags.config == null ? {} : { configPath: flags.config }),
      ...(flags.platform == null ? {} : { platform: flags.platform }),
      ...(flags.versionCode == null ? {} : { versionCode: flags.versionCode }),
    });

    return;
  }

  await runStatusCommand({
    ui,
    out,
    json: flags.json,
    live: flags.live,
    readiness: flags.readiness,
    ...(flags.config == null ? {} : { configPath: flags.config }),
  });
}

function isCommand(value: string): value is Command {
  return (
    value == 'init' ||
    value == 'doctor' ||
    value == 'ship' ||
    value == 'status' ||
    value == 'rollout'
  );
}

function readRolloutAction(value: string | undefined): RolloutAction {
  if (value == 'status' || value == 'hold' || value == 'resume' || value == 'schedule') {
    return value;
  }

  throw usageError('rollout needs status, hold, resume, or schedule.');
}

function parseFlags(args: readonly string[]): Flags {
  const flags: Flags = {
    yes: false,
    json: false,
    live: false,
    readiness: false,
    dryRun: false,
  };
  let index = 0;

  while (index < args.length) {
    const flag = args[index] ?? '';

    if (['--help', '-h'].includes(flag)) {
      throw usageError('Command help is not available; run launch --help.');
    }

    if (['--yes', '-y'].includes(flag)) {
      flags.yes = true;
      index += 1;

      continue;
    }

    if (flag == '--json') {
      flags.json = true;
      index += 1;

      continue;
    }

    if (flag == '--live') {
      flags.live = true;
      index += 1;

      continue;
    }

    if (flag == '--readiness') {
      flags.readiness = true;
      index += 1;

      continue;
    }

    if (flag == '--dry-run') {
      flags.dryRun = true;
      index += 1;

      continue;
    }

    if (flag == '--config') {
      // Value flags consume the token after the flag name.
      const value = args[index + 1];
      const configMissing = value == null || value.startsWith('--');

      if (configMissing) {
        throw usageError('--config needs a path.');
      }

      flags.config = value;
      index += 2;

      continue;
    }

    if (flag == '--platform') {
      // Value flags consume the token after the flag name.
      const value = args[index + 1];
      const platform = readPlatform(value);

      if (platform == null) {
        throw usageError('--platform needs ios or android.');
      }

      flags.platform = platform;
      index += 2;

      continue;
    }

    if (flag == '--version-code') {
      const value = args[index + 1];

      if (value == null || !/^\d+$/.test(value)) {
        throw usageError('--version-code needs a whole number.');
      }

      flags.versionCode = value;
      index += 2;

      continue;
    }

    throw usageError(`Unknown flag ${flag}.`);
  }

  return flags;
}

function validateFlags(command: Command, action: RolloutAction | null, flags: Flags): void {
  const jsonSupported = command == 'doctor' || command == 'status' || command == 'rollout';

  if (flags.json && !jsonSupported) {
    throw usageError(`--json is not available for ${command}.`);
  }

  if (flags.live && command != 'status') {
    throw usageError('--live is only available for status.');
  }

  if (flags.readiness && command != 'status') {
    throw usageError('--readiness is only available for status.');
  }

  if (flags.live && flags.readiness) {
    throw usageError('Use --live or --readiness, not both.');
  }

  if (flags.platform != null && command != 'ship' && command != 'rollout') {
    throw usageError('--platform is only available for ship and rollout.');
  }

  if (flags.dryRun && command != 'ship') {
    throw usageError('--dry-run is only available for ship.');
  }

  if (flags.versionCode != null && command != 'rollout') {
    throw usageError('--version-code is only available for rollout.');
  }

  if (flags.yes && command != 'ship' && command != 'rollout') {
    throw usageError('--yes is only available for ship and rollout.');
  }

  if (command == 'rollout' && action != 'status' && action != null && flags.platform == null) {
    throw usageError('--platform is required to change a rollout.');
  }
}

function readPlatform(value: string | undefined): Platform | null {
  if (value == 'ios') {
    return 'ios';
  }

  if (value == 'android') {
    return 'android';
  }

  return null;
}

function help(): string {
  return `launch — ship mobile apps with as little store UI as possible

Commands:
  init            Write launch.config.ts and save store credentials
  doctor          Check tools, credentials, and App Store prerequisites
  ship            Build, sign, upload, and submit for review
  status          Show the last ship
  rollout status  Read live phased-release or Play track state
  rollout hold    Pause an Apple phased release or halt a Play rollout
  rollout resume  Resume a paused or halted rollout
  rollout schedule Start Apple's seven-day phased release (Play: manual blocker)

Flags:
  --config <path>       Use another launch.config.ts
  --platform ios|android Ship or roll out one platform
  -y, --yes             Skip confirmation prompts (ship, rollout)
  --json                Machine-readable output (doctor, status, rollout)
  --live                Read live store state (status only)
  --readiness           List remaining manual blockers (status only)
  --dry-run             Preview ship steps without store changes (ship only)
  --version-code <n>    Target one Play release (rollout only)

One-time UI: create an ASC API key, create the App Store app record, accept agreements/tax/banking.
`;
}

function readVersion(): string {
  const packagePath = fileURLToPath(new URL('../../package.json', import.meta.url));
  const text = readFileSync(packagePath, 'utf8');
  const fields = readObject(readJson(text, 'package.json'), 'package.json');
  const version = readText(fields, 'version');

  if (version == null) {
    throw new Error('package.json needs a version.');
  }

  return version;
}

// Skip the Node binary and script path; the rest are CLI arguments.
export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  try {
    await runCli(argv);
  } catch (error) {
    const usage = isUsageError(error);
    const message = error instanceof Error ? error.message : String(error);

    console.error(usage ? `Usage error: ${message}` : `Error: ${message}`);
    process.exitCode = usage ? 2 : 1;
  }
}

// Node puts the launched script at argv[1]; compare it to this module URL.
const entryPath = process.argv[1];

if (entryPath != null && import.meta.url == pathToFileURL(entryPath).href) {
  await main();
}
