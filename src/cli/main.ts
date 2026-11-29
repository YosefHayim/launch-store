#!/usr/bin/env node

// A four-word CLI. No Commander; errors map to exit codes 1 and 2.

import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

import type { Platform } from '../types.ts';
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
}

const COMMANDS = ['init', 'doctor', 'ship', 'status'] as const;

type Command = (typeof COMMANDS)[number];

export async function runCli(
  argv: readonly string[],
  dependencies: CliDependencies = {},
): Promise<void> {
  const out = dependencies.out ?? console.log;
  const ui = dependencies.ui ?? createCliUi();
  const command = argv[0];

  if (command == null) {
    out(help());

    return;
  }

  const isHelpRequest = ['--help', '-h', 'help'].includes(command);

  if (isHelpRequest) {
    out(help());

    return;
  }

  const isVersionRequest = ['--version', '-v', 'version'].includes(command);

  if (isVersionRequest) {
    out(readVersion());

    return;
  }

  const isKnownCommand = isCommand(command);

  if (!isKnownCommand) {
    throw new UsageError(`Unknown command ${command}.`);
  }

  const flags = parseFlags(argv.slice(1));
  const isInit = command == 'init';

  if (isInit) {
    await runInit({ ui });

    return;
  }

  const isDoctor = command == 'doctor';

  if (isDoctor) {
    await runDoctorCommand({ ui, ...(flags.config == null ? {} : { configPath: flags.config }) });

    return;
  }

  const isShip = command == 'ship';

  if (isShip) {
    await runShipCommand({
      ui,
      yes: flags.yes,
      ...(flags.config == null ? {} : { configPath: flags.config }),
      ...(flags.platform == null ? {} : { platform: flags.platform }),
    });

    return;
  }

  await runStatusCommand({ ui, ...(flags.config == null ? {} : { configPath: flags.config }) });
}

function isCommand(value: string): value is Command {
  return COMMANDS.includes(value as Command);
}

function parseFlags(args: readonly string[]): Flags {
  const flags: Flags = { yes: false };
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

    if (flag == '--config') {
      const value = args[index + 1];

      if (value == null) {
        throw new UsageError('--config needs a path.');
      }

      if (value.startsWith('--')) {
        throw new UsageError('--config needs a path.');
      }

      flags.config = value;
      index += 2;

      continue;
    }

    if (flag == '--platform') {
      const value = args[index + 1];

      if (value == null) {
        throw new UsageError('--platform needs ios or android.');
      }

      const isSupported = ['ios', 'android'].includes(value);

      if (!isSupported) {
        throw new UsageError('--platform needs ios or android.');
      }

      flags.platform = value as Platform;
      index += 2;

      continue;
    }

    throw new UsageError(`Unknown flag ${flag}.`);
  }

  return flags;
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
  --platform ios|android Ship one platform
  -y, --yes             Skip confirmation prompts (CI)

One-time UI: create an ASC API key, create the App Store app record, accept agreements/tax/banking.
`;
}

function readVersion(): string {
  const packagePath = fileURLToPath(new URL('../../package.json', import.meta.url));
  const packageJson = JSON.parse(readFileSync(packagePath, 'utf8')) as { version: string };

  return packageJson.version;
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  try {
    await runCli(argv);
  } catch (error) {
    const isUsage = error instanceof UsageError;
    const message = error instanceof Error ? error.message : String(error);

    console.error(isUsage ? `Usage error: ${message}` : `Error: ${message}`);
    process.exitCode = isUsage ? 2 : 1;
  }
}

const entryPath = process.argv[1];

if (entryPath != null && import.meta.url == pathToFileURL(entryPath).href) {
  await main();
}
