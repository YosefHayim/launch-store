#!/usr/bin/env -S node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON

// A small command tree. No Commander; errors map to exit codes 1 and 2.

import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { parseDocument, pickErrorMessage, pickString, requireFields } from '#src/unknown-fields';
import { parseAdoptArguments, runAdoptCommand } from '#src/cli/adopt';
import { isUsageError, usageError } from '#src/cli/command-arguments';
import { parseCredentialsArguments, runCredentialsCommand } from '#src/cli/credentials';
import { parseDoctorArguments, runDoctorCommand } from '#src/cli/doctor';
import { runInitCommand } from '#src/cli/init';
import { parseMigrateArguments, runMigrateCommand } from '#src/cli/migrate';
import { parsePricesArguments, runPricesCommand } from '#src/cli/prices';
import { parseReleaseArguments, runReleaseCommand } from '#src/cli/release';
import { parseReportsArguments, runReportsCommand } from '#src/cli/reports';
import { parseReviewsArguments, runReviewsCommand } from '#src/cli/reviews';
import { parseRolloutArguments, runRolloutCommand } from '#src/cli/rollout';
import { parseShareArguments, runShareCommand } from '#src/cli/share';
import { parseSnapshotArguments, runSnapshotCommand } from '#src/cli/snapshot';
import { parseStatusArguments, runStatusCommand } from '#src/cli/status';
import { parseSubmitArguments, runSubmitCommand } from '#src/cli/submit';
import { parsePlanArguments, parseSyncArguments, runSyncCommand } from '#src/cli/sync';
import { parseTeamArguments, runTeamCommand } from '#src/cli/team';
import { parseTestFlightArguments, runTestFlightCommand } from '#src/cli/testflight';
import {
  createCliUi,
  type CliUi,
  escapeTerminalControls,
  removeTerminalControls,
} from '#src/cli/ui';
import { parseUploadArguments, runUploadCommand } from '#src/cli/upload';
import { describeUsage } from '#src/cli/usage';

export interface CliDependencies {
  ui?: CliUi;
  out?: (message: string) => void;
}

interface CommandCall {
  command: string;
  commandArguments: string[];
  ui: CliUi;
  out: (message: string) => void;
}

export async function runCli(
  argv: readonly string[],
  dependencies: CliDependencies = {},
): Promise<void> {
  const out = dependencies.out ?? printLine;
  const ui = dependencies.ui ?? createCliUi();
  const [command, ...commandArguments] = argv;

  if (command == null || ['--help', '-h', 'help'].includes(command)) {
    out(describeUsage());

    return;
  }

  if (['--version', '-v', 'version'].includes(command)) {
    out(loadPackageVersion());

    return;
  }

  if (commandArguments.includes('--help') || commandArguments.includes('-h')) {
    throw usageError('Command help is not available; run launch --help.');
  }

  await runCommand({ command, commandArguments, ui, out });
}

async function runCommand({ command, commandArguments, ui, out }: CommandCall): Promise<void> {
  switch (command) {
    case 'init':
      rejectArguments(commandArguments);
      await runInitCommand({ ui });
      break;
    case 'doctor':
      await runDoctorCommand({ ui, out, ...parseDoctorArguments(commandArguments) });
      break;
    case 'upload':
      await runUploadCommand({ ui, ...parseUploadArguments(commandArguments) });
      break;
    case 'share':
      await runShareCommand({ ui, out, ...parseShareArguments(commandArguments) });
      break;
    case 'prices':
      await runPricesCommand({ ui, out, ...parsePricesArguments(commandArguments) });
      break;
    case 'submit':
      await runSubmitCommand({ ui, out, ...parseSubmitArguments(commandArguments) });
      break;
    case 'release':
      await runReleaseCommand({ ui, out, ...parseReleaseArguments(commandArguments) });
      break;
    case 'reviews':
      await runReviewsCommand({ ui, out, ...parseReviewsArguments(commandArguments) });
      break;
    case 'status':
      await runStatusCommand({ ui, out, ...parseStatusArguments(commandArguments) });
      break;
    case 'rollout':
      await runRolloutCommand({ ui, out, ...parseRolloutArguments(commandArguments) });
      break;
    case 'plan':
      await runSyncCommand({ ui, out, ...parsePlanArguments(commandArguments) });
      break;
    case 'sync':
      await runSyncCommand({ ui, out, ...parseSyncArguments(commandArguments) });
      break;
    case 'snapshot':
      await runSnapshotCommand({ ui, out, ...parseSnapshotArguments(commandArguments) });
      break;
    case 'adopt':
      await runAdoptCommand({ ui, out, ...parseAdoptArguments(commandArguments) });
      break;
    case 'testflight':
      await runTestFlightCommand({ ui, out, ...parseTestFlightArguments(commandArguments) });
      break;
    case 'team':
      await runTeamCommand({ ui, out, ...parseTeamArguments(commandArguments) });
      break;
    case 'reports':
      await runReportsCommand({ ui, out, ...parseReportsArguments(commandArguments) });
      break;
    case 'credentials':
      await runCredentialsCommand({ ui, out, ...parseCredentialsArguments(commandArguments) });
      break;
    case 'migrate':
      await runMigrateCommand({ ui, out, ...parseMigrateArguments(commandArguments) });
      break;
    default:
      throw usageError(`Unknown command ${command}.`);
  }
}

function rejectArguments(commandArguments: string[]): void {
  parseArgs({ args: commandArguments, options: {} });
}

function loadPackageVersion(): string {
  const packagePath = fileURLToPath(new URL('../../package.json', import.meta.url));
  const packageFile = readFileSync(packagePath, 'utf8');
  const packageDocument = parseDocument(packageFile, 'package.json');
  const version = pickString(requireFields(packageDocument, 'package.json'), 'version');

  if (version == null) {
    throw new Error('package.json needs a version.');
  }

  return version;
}

/**
 * Prints one line of command output to stdout. Control characters are escaped, not removed,
 * so --json output still parses to the store's own text.
 */
function printLine(line: string): void {
  console.log(escapeTerminalControls(line));
}

// Skip the Node binary and script path; the rest are CLI arguments.
export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  try {
    await runCli(argv);
  } catch (error) {
    const message = pickErrorMessage(error);

    if (isUsageError(error)) {
      console.error(removeTerminalControls(`Usage error: ${message}`));
      process.exitCode = 2;

      return;
    }

    console.error(removeTerminalControls(`Error: ${message}`));
    process.exitCode = 1;
  }
}

// Node puts the launched script at argv[1]; compare it to this module URL. A global install
// starts through a symlink, and import.meta.url is the real path, so compare real paths.
const launchedScriptPath = process.argv[1];
const isLaunchedDirectly =
  launchedScriptPath != null &&
  import.meta.url == pathToFileURL(realpathSync(launchedScriptPath)).href;

if (isLaunchedDirectly) {
  await main();
}
