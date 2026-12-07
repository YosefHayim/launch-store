#!/usr/bin/env node

// A small command tree. No Commander; errors map to exit codes 1 and 2.

import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

import type { Platform } from '../launch-settings.ts';
import { pickErrorMessage, readJson, readObject, readText } from '../unknown-fields.ts';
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
  const hasNoCommand = command == null;

  if (hasNoCommand) {
    out(help());

    return;
  }

  const isHelpRequested = ['--help', '-h', 'help'].includes(command);

  if (isHelpRequested) {
    out(help());

    return;
  }

  const isVersionRequested = ['--version', '-v', 'version'].includes(command);

  if (isVersionRequested) {
    out(readVersion());

    return;
  }

  if (!isCommand(command)) {
    throw usageError(`Unknown command ${command}.`);
  }

  const isRolloutCommand = command == 'rollout';

  if (isRolloutCommand) {
    // rollout takes an action word before its flags.
    const rolloutAction = readRolloutAction(argv[1]);
    const flags = parseFlags(argv.slice(2));

    validateFlags(command, rolloutAction, flags);
    await runRolloutCommand({
      ui,
      out,
      action: rolloutAction,
      yes: flags.yes,
      json: flags.json,
      configPath: flags.config,
      platform: flags.platform,
      versionCode: flags.versionCode,
    });

    return;
  }

  const flags = parseFlags(argv.slice(1));

  validateFlags(command, null, flags);

  switch (command) {
    case 'init':
      await runInit({ ui });

      return;
    case 'doctor':
      await runDoctorCommand({ ui, out, json: flags.json, configPath: flags.config });

      return;
    case 'ship':
      await runShipCommand({
        ui,
        yes: flags.yes,
        dryRun: flags.dryRun,
        configPath: flags.config,
        platform: flags.platform,
      });

      return;
    case 'status':
      await runStatusCommand({
        ui,
        out,
        json: flags.json,
        live: flags.live,
        readiness: flags.readiness,
        configPath: flags.config,
      });

      return;
  }
}

function isCommand(token: string): token is Command {
  switch (token) {
    case 'init':
    case 'doctor':
    case 'ship':
    case 'status':
    case 'rollout':
      return true;
    default:
      return false;
  }
}

function readRolloutAction(actionToken: string | undefined): RolloutAction {
  switch (actionToken) {
    case 'status':
    case 'hold':
    case 'resume':
    case 'schedule':
      return actionToken;
    default:
      throw usageError('rollout needs status, hold, resume, or schedule.');
  }
}

function parseFlags(flagTokens: readonly string[]): Flags {
  const flags: Flags = {
    yes: false,
    json: false,
    live: false,
    readiness: false,
    dryRun: false,
  };
  let index = 0;

  while (index < flagTokens.length) {
    const flag = flagTokens[index];
    // Value flags read the token after the flag name.
    const nextToken = flagTokens[index + 1];

    switch (flag) {
      case '--help':
      case '-h':
        throw usageError('Command help is not available; run launch --help.');
      case '--yes':
      case '-y':
        flags.yes = true;
        index += 1;
        break;
      case '--json':
        flags.json = true;
        index += 1;
        break;
      case '--live':
        flags.live = true;
        index += 1;
        break;
      case '--readiness':
        flags.readiness = true;
        index += 1;
        break;
      case '--dry-run':
        flags.dryRun = true;
        index += 1;
        break;
      case '--config': {
        const isConfigPathMissing = nextToken == null || nextToken.startsWith('--');

        if (isConfigPathMissing) {
          throw usageError('--config needs a path.');
        }

        flags.config = nextToken;
        index += 2;
        break;
      }
      case '--platform': {
        const platform = readPlatform(nextToken);
        const isPlatformMissing = platform == null;

        if (isPlatformMissing) {
          throw usageError('--platform needs ios or android.');
        }

        flags.platform = platform;
        index += 2;
        break;
      }
      case '--version-code': {
        // Matches a token made only of digits.
        const isWholeNumber = nextToken != null && /^\d+$/.test(nextToken);

        if (!isWholeNumber) {
          throw usageError('--version-code needs a whole number.');
        }

        flags.versionCode = nextToken;
        index += 2;
        break;
      }
      default:
        throw usageError(`Unknown flag ${String(flag)}.`);
    }
  }

  return flags;
}

function validateFlags(command: Command, rolloutAction: RolloutAction | null, flags: Flags): void {
  const isStatusCommand = command == 'status';
  const isShipCommand = command == 'ship';
  const isRolloutCommand = command == 'rollout';
  const canPrintJson = command == 'doctor' || isStatusCommand || isRolloutCommand;
  const canPickPlatform = isShipCommand || isRolloutCommand;
  const hasPlatform = flags.platform != null;
  const hasVersionCode = flags.versionCode != null;
  const isRolloutChange = rolloutAction != null && rolloutAction != 'status';

  const isJsonUnavailable = flags.json && !canPrintJson;

  if (isJsonUnavailable) {
    throw usageError(`--json is not available for ${command}.`);
  }

  const isLiveUnavailable = flags.live && !isStatusCommand;

  if (isLiveUnavailable) {
    throw usageError('--live is only available for status.');
  }

  const isReadinessUnavailable = flags.readiness && !isStatusCommand;

  if (isReadinessUnavailable) {
    throw usageError('--readiness is only available for status.');
  }

  const hasLiveAndReadiness = flags.live && flags.readiness;

  if (hasLiveAndReadiness) {
    throw usageError('Use --live or --readiness, not both.');
  }

  const isPlatformUnavailable = hasPlatform && !canPickPlatform;

  if (isPlatformUnavailable) {
    throw usageError('--platform is only available for ship and rollout.');
  }

  const isDryRunUnavailable = flags.dryRun && !isShipCommand;

  if (isDryRunUnavailable) {
    throw usageError('--dry-run is only available for ship.');
  }

  const isVersionCodeUnavailable = hasVersionCode && !isRolloutCommand;

  if (isVersionCodeUnavailable) {
    throw usageError('--version-code is only available for rollout.');
  }

  const isYesUnavailable = flags.yes && !canPickPlatform;

  if (isYesUnavailable) {
    throw usageError('--yes is only available for ship and rollout.');
  }

  const isPlatformMissingForChange = isRolloutChange && !hasPlatform;

  if (isPlatformMissingForChange) {
    throw usageError('--platform is required to change a rollout.');
  }
}

function readPlatform(platformToken: string | undefined): Platform | null {
  switch (platformToken) {
    case 'ios':
    case 'android':
      return platformToken;
    default:
      return null;
  }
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
  const hasVersion = version != null;

  if (!hasVersion) {
    throw new Error('package.json needs a version.');
  }

  return version;
}

// Skip the Node binary and script path; the rest are CLI arguments.
export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  try {
    await runCli(argv);
  } catch (error) {
    const message = pickErrorMessage(error);

    if (isUsageError(error)) {
      console.error(`Usage error: ${message}`);
      process.exitCode = 2;

      return;
    }

    console.error(`Error: ${message}`);
    process.exitCode = 1;
  }
}

// Node puts the launched script at argv[1]; compare it to this module URL.
const entryPath = process.argv[1];
const isLaunchedDirectly = entryPath != null && import.meta.url == pathToFileURL(entryPath).href;

if (isLaunchedDirectly) {
  await main();
}
