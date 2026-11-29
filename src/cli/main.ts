#!/usr/bin/env node

// A four-word CLI. No Commander; errors map to exit codes 1 and 2.

import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

import type { Platform } from '../types.ts';
import { readJson, readObject, readText } from '../values.ts';
import { runDoctorCommand } from './doctor.ts';
import { runInit } from './init.ts';
import { runShipCommand } from './ship.ts';
import { runStatusCommand } from './status.ts';
import { createCliUi, type CliUi } from './ui.ts';

export interface CliDependencies {
  ui?: CliUi;
  out?: (message: string) => void;
}

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UsageError';
  }
}

interface Flags {
  config?: string;
  platform?: Platform;
  yes: boolean;
  json: boolean;
  live: boolean;
  readiness: boolean;
}

type Command = 'init' | 'doctor' | 'ship' | 'status';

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
    throw new UsageError(`Unknown command ${command}.`);
  }

  const flags = parseFlags(argv.slice(1));
  validateFlags(command, flags);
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
      ...(flags.config == null ? {} : { configPath: flags.config }),
      ...(flags.platform == null ? {} : { platform: flags.platform }),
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
  return value == 'init' || value == 'doctor' || value == 'ship' || value == 'status';
}

function parseFlags(args: readonly string[]): Flags {
  const flags: Flags = { yes: false, json: false, live: false, readiness: false };
  let index = 0;

  while (index < args.length) {
    const flag = args[index] ?? '';

    if (['--help', '-h'].includes(flag)) {
      throw new UsageError('Command help is not available; run launch --help.');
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

    if (flag == '--config') {
      // Value flags consume the token after the flag name.
      const value = args[index + 1];
      const configMissing = value == null || value.startsWith('--');

      if (configMissing) {
        throw new UsageError('--config needs a path.');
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
        throw new UsageError('--platform needs ios or android.');
      }

      flags.platform = platform;
      index += 2;

      continue;
    }

    throw new UsageError(`Unknown flag ${flag}.`);
  }

  return flags;
}

function validateFlags(command: Command, flags: Flags): void {
  const jsonSupported = command == 'doctor' || command == 'status';

  if (flags.json && !jsonSupported) {
    throw new UsageError(`--json is not available for ${command}.`);
  }

  if (flags.live && command != 'status') {
    throw new UsageError('--live is only available for status.');
  }

  if (flags.readiness && command != 'status') {
    throw new UsageError('--readiness is only available for status.');
  }

  if (flags.live && flags.readiness) {
    throw new UsageError('Use --live or --readiness, not both.');
  }

  if (flags.platform != null && command != 'ship') {
    throw new UsageError('--platform is only available for ship.');
  }

  if (flags.yes && command != 'ship') {
    throw new UsageError('--yes is only available for ship.');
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
  init     Write launch.config.ts and save store credentials
  doctor   Check tools, credentials, and App Store prerequisites
  ship     Build, sign, upload, and submit for review
  status   Show the last ship

Flags:
  --config <path>       Use another launch.config.ts
  --platform ios|android Ship one platform (ship only)
  -y, --yes             Skip confirmation prompts (ship only)
  --json                Machine-readable output (doctor, status)
  --live                Read live store state (status only)
  --readiness           List remaining manual blockers (status only)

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
    const usageError = error instanceof UsageError;
    const message = error instanceof Error ? error.message : String(error);

    console.error(usageError ? `Usage error: ${message}` : `Error: ${message}`);
    process.exitCode = usageError ? 2 : 1;
  }
}

// Node puts the launched script at argv[1]; compare it to this module URL.
const entryPath = process.argv[1];

if (entryPath != null && import.meta.url == pathToFileURL(entryPath).href) {
  await main();
}
