#!/usr/bin/env -S node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON

// A small command tree. No Commander; errors map to exit codes 1 and 2.

import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

import type { Platform } from '#src/settings/launch-settings';
import {
  isPriceAmount,
  pickErrorMessage,
  parseDocument,
  requireFields,
  pickString,
} from '#src/unknown-fields';
import { runDoctorCommand } from '#src/cli/doctor';
import { runInitCommand } from '#src/cli/init';
import { type BasePrice, runPricesCommand } from '#src/cli/prices';
import { runReleaseCommand } from '#src/cli/release';
import { runSubmitCommand } from '#src/cli/submit';
import { type ReviewsTask, runReviewsCommand } from '#src/cli/reviews';
import { runSnapshotCommand, type SnapshotTask } from '#src/cli/snapshot';
import { runAdoptCommand } from '#src/cli/adopt';
import { runTestFlightCommand, type TestFlightTask } from '#src/cli/testflight';
import { runTeamCommand, type TeamTask } from '#src/cli/team';
import { runReportsCommand, type ReportsTask } from '#src/cli/reports';
import { runCredentialsCommand, type CredentialsTask } from '#src/cli/credentials';
import { type MigratedToolName, runMigrateCommand } from '#src/cli/migrate';
import { type RolloutAction, runRolloutCommand } from '#src/cli/rollout';
import { runShareCommand } from '#src/cli/share';
import { runBuildCommand } from '#src/cli/build';
import { runUploadCommand } from '#src/cli/upload';
import { runStatusCommand } from '#src/cli/status';
import { runSyncCommand } from '#src/cli/sync';
import {
  createCliUi,
  type CliUi,
  escapeTerminalControls,
  removeTerminalControls,
} from '#src/cli/ui';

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
  settingsPath?: string;
  platform?: Platform;
  versionCode?: string;
  fromTrack?: string;
  aabPath?: string;
  outFolder?: string;
  force: boolean;
  yes: boolean;
  isAgentReportRequested: boolean;
  live: boolean;
  readiness: boolean;
  dryRun: boolean;
}

type Command =
  | 'init'
  | 'doctor'
  | 'build'
  | 'upload'
  | 'share'
  | 'prices'
  | 'submit'
  | 'release'
  | 'reviews'
  | 'status'
  | 'rollout'
  | 'plan'
  | 'sync'
  | 'snapshot'
  | 'adopt'
  | 'testflight'
  | 'team'
  | 'reports'
  | 'credentials'
  | 'migrate';

export async function runCli(
  argv: readonly string[],
  dependencies: CliDependencies = {},
): Promise<void> {
  const out = dependencies.out ?? printLine;
  const ui = dependencies.ui ?? createCliUi();
  // The first token is the command; everything after it is flags.
  const command = argv[0];
  const hasNoCommand = command == null;

  if (hasNoCommand) {
    out(describeUsage());

    return;
  }

  const isHelpRequested = ['--help', '-h', 'help'].includes(command);

  if (isHelpRequested) {
    out(describeUsage());

    return;
  }

  const isVersionRequested = ['--version', '-v', 'version'].includes(command);

  if (isVersionRequested) {
    out(loadPackageVersion());

    return;
  }

  if (!isCommand(command)) {
    throw usageError(`Unknown command ${command}.`);
  }

  const isRolloutCommand = command == 'rollout';

  if (isRolloutCommand) {
    // rollout takes an action word before its flags.
    const rolloutAction = parseRolloutAction(argv[1]);
    const flags = parseFlags(argv.slice(2));

    validateFlags(command, rolloutAction, flags);
    await runRolloutCommand({
      ui,
      out,
      action: rolloutAction,
      yes: flags.yes,
      isAgentReportRequested: flags.isAgentReportRequested,
      settingsPath: flags.settingsPath,
      platform: flags.platform,
      versionCode: flags.versionCode,
    });

    return;
  }

  const isPricesCommand = command == 'prices';

  if (isPricesCommand) {
    // prices takes the amount and its territory or currency before its flags.
    const basePrice = parseBasePrice(argv[1], argv[2]);
    const flags = parseFlags(argv.slice(3));

    validateFlags(command, null, flags);

    const platform = flags.platform;
    const hasNoPlatform = platform == null;

    if (hasNoPlatform) {
      throw usageError('prices needs --platform ios or android.');
    }

    await runPricesCommand({
      ui,
      out,
      platform,
      basePrice,
      isAgentReportRequested: flags.isAgentReportRequested,
      settingsPath: flags.settingsPath,
    });

    return;
  }

  const isReviewsCommand = command == 'reviews';

  if (isReviewsCommand) {
    // reviews takes an action word, then the review ID and the reply, before its flags.
    const reviewsTask = parseReviewsTask(argv.slice(1));
    const flags = parseFlags(argv.slice(1 + countReviewsTaskTokens(reviewsTask)));

    validateFlags(command, null, flags);

    const platform = flags.platform;
    const hasNoPlatform = platform == null;

    if (hasNoPlatform) {
      throw usageError('reviews needs --platform ios or android.');
    }

    await runReviewsCommand({
      ui,
      out,
      platform,
      reviewsTask,
      yes: flags.yes,
      isAgentReportRequested: flags.isAgentReportRequested,
      settingsPath: flags.settingsPath,
    });

    return;
  }

  const isAdoptCommand = command == 'adopt';

  if (isAdoptCommand) {
    const flags = parseFlags(argv.slice(1));

    validateFlags(command, null, flags);

    await runAdoptCommand({
      ui,
      out,
      yes: flags.yes,
      isAgentReportRequested: flags.isAgentReportRequested,
      settingsPath: flags.settingsPath,
    });

    return;
  }

  const isSnapshotCommand = command == 'snapshot';

  if (isSnapshotCommand) {
    // snapshot takes an action word, then the snapshot ID, before its flags.
    const snapshotTask = parseSnapshotTask(argv.slice(1));
    const flags = parseFlags(argv.slice(1 + countSnapshotTaskTokens(snapshotTask)));

    validateFlags(command, null, flags);

    await runSnapshotCommand({
      ui,
      out,
      snapshotTask,
      yes: flags.yes,
      isAgentReportRequested: flags.isAgentReportRequested,
      settingsPath: flags.settingsPath,
    });

    return;
  }

  const isTestFlightCommand = command == 'testflight';

  if (isTestFlightCommand) {
    // testflight takes an action word, then the feedback ID crash-log needs, before its flags.
    const testflightTask = parseTestFlightTask(argv.slice(1));
    const flags = parseFlags(argv.slice(1 + countTestFlightTaskTokens(testflightTask)));

    validateFlags(command, null, flags);

    await runTestFlightCommand({
      ui,
      out,
      testflightTask,
      yes: flags.yes,
      isAgentReportRequested: flags.isAgentReportRequested,
      settingsPath: flags.settingsPath,
    });

    return;
  }

  const isTeamCommand = command == 'team';

  if (isTeamCommand) {
    // team takes one action word before its flags.
    const teamTask = parseTeamTask(argv[1]);
    const flags = parseFlags(argv.slice(2));

    validateFlags(command, null, flags);

    await runTeamCommand({
      ui,
      out,
      teamTask,
      isAgentReportRequested: flags.isAgentReportRequested,
    });

    return;
  }

  const isReportsCommand = command == 'reports';

  if (isReportsCommand) {
    // reports takes an action word, then the report date for sales and finance, before its flags.
    const reportsTask = parseReportsTask(argv.slice(1));
    const flags = parseFlags(argv.slice(1 + countReportsTaskTokens(reportsTask)));

    validateFlags(command, null, flags);

    await runReportsCommand({
      ui,
      out,
      reportsTask,
      isAgentReportRequested: flags.isAgentReportRequested,
      settingsPath: flags.settingsPath,
    });

    return;
  }

  const isCredentialsCommand = command == 'credentials';

  if (isCredentialsCommand) {
    // credentials takes a kind, an action, and the action's own words before its flags.
    const credentialsTask = parseCredentialsTask(argv.slice(1));
    const flags = parseFlags(argv.slice(1 + countCredentialsTaskTokens(credentialsTask)));

    validateFlags(command, null, flags);

    await runCredentialsCommand({
      ui,
      out,
      credentialsTask,
      yes: flags.yes,
      isAgentReportRequested: flags.isAgentReportRequested,
      settingsPath: flags.settingsPath,
    });

    return;
  }

  const isMigrateCommand = command == 'migrate';

  if (isMigrateCommand) {
    // migrate takes the tool it reads (eas or fastlane) before its flags.
    const migratedTool = parseMigratedToolName(argv[1]);
    const flags = parseFlags(argv.slice(2));

    validateFlags(command, null, flags);

    await runMigrateCommand({
      ui,
      out,
      migratedTool,
      migrationTarget: {
        outFolder: flags.outFolder ?? null,
        dryRun: flags.dryRun,
        force: flags.force,
      },
      isAgentReportRequested: flags.isAgentReportRequested,
    });

    return;
  }

  const flags = parseFlags(argv.slice(1));

  validateFlags(command, null, flags);

  switch (command) {
    case 'init':
      await runInitCommand({ ui });

      return;
    case 'doctor':
      await runDoctorCommand({
        ui,
        out,
        isAgentReportRequested: flags.isAgentReportRequested,
        settingsPath: flags.settingsPath,
      });

      return;
    case 'build':
      await runBuildCommand({
        ui,
        yes: flags.yes,
        dryRun: flags.dryRun,
        settingsPath: flags.settingsPath,
        platform: flags.platform,
      });

      return;
    case 'upload':
      await runUploadCommand({
        ui,
        yes: flags.yes,
        dryRun: flags.dryRun,
        settingsPath: flags.settingsPath,
        platform: flags.platform,
      });

      return;
    case 'share':
      await runShareCommand({
        ui,
        out,
        yes: flags.yes,
        isAgentReportRequested: flags.isAgentReportRequested,
        settingsPath: flags.settingsPath,
        aabPath: flags.aabPath,
      });

      return;
    case 'submit':
      await runSubmitCommand({
        ui,
        out,
        yes: flags.yes,
        isAgentReportRequested: flags.isAgentReportRequested,
        settingsPath: flags.settingsPath,
        platform: flags.platform,
        versionCode: flags.versionCode,
        fromTrack: flags.fromTrack,
      });

      return;
    case 'release':
      await runReleaseCommand({
        ui,
        out,
        yes: flags.yes,
        isAgentReportRequested: flags.isAgentReportRequested,
        settingsPath: flags.settingsPath,
        platform: flags.platform,
      });

      return;
    case 'status':
      await runStatusCommand({
        ui,
        out,
        isAgentReportRequested: flags.isAgentReportRequested,
        live: flags.live,
        readiness: flags.readiness,
        settingsPath: flags.settingsPath,
      });

      return;
    case 'plan':
    case 'sync': {
      // sync --dry-run stops after the plan, the same as launch plan.
      const isPlanOnly = command == 'plan' || flags.dryRun;
      let syncCommand: 'plan' | 'sync' = 'sync';

      if (isPlanOnly) {
        syncCommand = 'plan';
      }

      await runSyncCommand({
        ui,
        out,
        command: syncCommand,
        yes: flags.yes,
        isAgentReportRequested: flags.isAgentReportRequested,
        settingsPath: flags.settingsPath,
      });

      return;
    }
  }
}

function isCommand(token: string): token is Command {
  switch (token) {
    case 'init':
    case 'doctor':
    case 'build':
    case 'upload':
    case 'share':
    case 'prices':
    case 'submit':
    case 'release':
    case 'reviews':
    case 'status':
    case 'rollout':
    case 'plan':
    case 'sync':
    case 'snapshot':
    case 'adopt':
    case 'testflight':
    case 'team':
    case 'reports':
    case 'credentials':
    case 'migrate':
      return true;
    default:
      return false;
  }
}

function parseMigratedToolName(toolToken: string | undefined): MigratedToolName {
  switch (toolToken) {
    case 'eas':
    case 'fastlane':
      return toolToken;
    default:
      throw usageError('migrate needs eas or fastlane.');
  }
}

function parseRolloutAction(actionToken: string | undefined): RolloutAction {
  switch (actionToken) {
    case 'status':
    case 'hold':
    case 'resume':
    case 'complete':
    case 'schedule':
      return actionToken;
    default:
      throw usageError('rollout needs status, hold, resume, complete, or schedule.');
  }
}

function parseReviewsTask(taskTokens: readonly string[]): ReviewsTask {
  const [action, reviewId, replyComment] = taskTokens;
  const isReviewIdMissing = reviewId == null || reviewId.startsWith('--');

  switch (action) {
    case 'list':
      return { action };
    case 'get':
      if (isReviewIdMissing) {
        throw usageError('reviews get needs a review ID.');
      }

      return { action, reviewId };
    case 'reply': {
      const isReplyMissing =
        replyComment == null || replyComment.startsWith('--') || replyComment.trim() == '';

      if (isReviewIdMissing || isReplyMissing) {
        throw usageError('reviews reply needs a review ID and the reply in quotes.');
      }

      return { action, reviewId, replyComment };
    }
    default:
      throw usageError('reviews needs list, get, or reply.');
  }
}

function parseSnapshotTask(taskTokens: readonly string[]): SnapshotTask {
  const [action, snapshotId] = taskTokens;
  const isSnapshotIdMissing = snapshotId == null || snapshotId.startsWith('--');

  switch (action) {
    case 'list':
      return { action };
    case 'diff':
    case 'restore':
      if (isSnapshotIdMissing) {
        throw usageError(`snapshot ${action} needs a snapshot ID from launch snapshot list.`);
      }

      return { action, snapshotId };
    default:
      throw usageError('snapshot needs list, diff, or restore.');
  }
}

/** The action word plus the snapshot ID diff and restore take. */
function countSnapshotTaskTokens(snapshotTask: SnapshotTask): number {
  switch (snapshotTask.action) {
    case 'list':
      return 1;
    case 'diff':
    case 'restore':
      return 2;
  }
}

function parseTestFlightTask(taskTokens: readonly string[]): TestFlightTask {
  const [action, feedbackId] = taskTokens;
  const isFeedbackIdMissing = feedbackId == null || feedbackId.startsWith('--');

  switch (action) {
    case 'status':
    case 'submit':
    case 'feedback':
      return { action };
    case 'crash-log':
      if (isFeedbackIdMissing) {
        throw usageError(
          'testflight crash-log needs a feedback ID from launch testflight feedback.',
        );
      }

      return { action, feedbackId };
    default:
      throw usageError('testflight needs status, submit, feedback, or crash-log.');
  }
}

function parseTeamTask(action: string | undefined): TeamTask {
  switch (action) {
    case 'users':
    case 'sandbox-testers':
      return { action };
    default:
      throw usageError('team needs users or sandbox-testers.');
  }
}

function parseReportsTask(taskTokens: readonly string[]): ReportsTask {
  const [action, reportDate] = taskTokens;
  const isReportDateMissing = reportDate == null || reportDate.startsWith('--');

  switch (action) {
    case 'sales':
      if (isReportDateMissing) {
        throw usageError(
          'reports sales needs a day (YYYY-MM-DD), month (YYYY-MM), or year (YYYY).',
        );
      }

      return { action, reportDate };
    case 'finance':
      if (isReportDateMissing) {
        throw usageError('reports finance needs an Apple fiscal month (YYYY-MM).');
      }

      return { action, reportDate };
    case 'vitals':
      return { action };
    default:
      throw usageError('reports needs sales, finance, or vitals.');
  }
}

function parseCredentialsTask(taskTokens: readonly string[]): CredentialsTask {
  const [kind, action, firstWord, secondWord] = taskTokens;

  switch (kind) {
    case 'certificates':
      switch (action) {
        case 'list':
        case 'create':
          return { kind, action };
        case 'revoke':
          return {
            kind,
            action,
            certificateId: requireTaskWord(
              firstWord,
              'credentials certificates revoke needs a certificate ID.',
            ),
          };
        default:
          throw usageError('credentials certificates needs list, create, or revoke.');
      }
    case 'profiles':
      switch (action) {
        case 'list':
        case 'create':
          return { kind, action };
        case 'delete':
          return {
            kind,
            action,
            profileId: requireTaskWord(
              firstWord,
              'credentials profiles delete needs a profile ID.',
            ),
          };
        default:
          throw usageError('credentials profiles needs list, create, or delete.');
      }
    case 'devices':
      switch (action) {
        case 'list':
          return { kind, action };
        case 'register':
          return {
            kind,
            action,
            deviceRegistration: {
              name: requireTaskWord(
                firstWord,
                'credentials devices register needs a name and a UDID.',
              ),
              udid: requireTaskWord(
                secondWord,
                'credentials devices register needs a name and a UDID.',
              ),
            },
          };
        case 'disable':
          return {
            kind,
            action,
            deviceId: requireTaskWord(firstWord, 'credentials devices disable needs a device ID.'),
          };
        default:
          throw usageError('credentials devices needs list, register, or disable.');
      }
    case 'keystore':
      switch (action) {
        case 'status':
        case 'create':
          return { kind, action };
        case 'import':
          return {
            kind,
            action,
            keystorePath: requireTaskWord(
              firstWord,
              'credentials keystore import needs a keystore file.',
            ),
          };
        default:
          throw usageError('credentials keystore needs status, create, or import.');
      }
    default:
      throw usageError('credentials needs certificates, profiles, devices, or keystore.');
  }
}

/** A word the task needs, such as an ID; a flag in its place means it is missing. */
function requireTaskWord(taskWord: string | undefined, usageMessage: string): string {
  const isTaskWordMissing = taskWord == null || taskWord.startsWith('--');

  if (isTaskWordMissing) {
    throw usageError(usageMessage);
  }

  return taskWord;
}

/** The kind and action words plus the words the action takes. */
function countCredentialsTaskTokens(credentialsTask: CredentialsTask): number {
  switch (credentialsTask.action) {
    case 'list':
    case 'create':
    case 'status':
      return 2;
    case 'revoke':
    case 'delete':
    case 'disable':
    case 'import':
      return 3;
    case 'register':
      return 4;
  }
}

/** The action word plus the report date sales and finance take. */
function countReportsTaskTokens(reportsTask: ReportsTask): number {
  switch (reportsTask.action) {
    case 'vitals':
      return 1;
    case 'sales':
    case 'finance':
      return 2;
  }
}

/** The action word plus the feedback ID crash-log takes. */
function countTestFlightTaskTokens(testflightTask: TestFlightTask): number {
  switch (testflightTask.action) {
    case 'status':
    case 'submit':
    case 'feedback':
      return 1;
    case 'crash-log':
      return 2;
  }
}

/** The action word plus the review ID and the reply the action takes. */
function countReviewsTaskTokens(reviewsTask: ReviewsTask): number {
  switch (reviewsTask.action) {
    case 'list':
      return 1;
    case 'get':
      return 2;
    case 'reply':
      return 3;
  }
}

function parseBasePrice(
  amountToken: string | undefined,
  priceCodeToken: string | undefined,
): BasePrice {
  const isAmount = amountToken != null && isPriceAmount(amountToken);
  const isPriceCodeMissing = priceCodeToken == null || priceCodeToken.startsWith('--');

  if (!isAmount || isPriceCodeMissing) {
    throw usageError('prices needs an amount and a territory or currency, such as 0.99 USA.');
  }

  return { amount: amountToken, priceCode: priceCodeToken };
}

function parseFlags(flagTokens: readonly string[]): Flags {
  const flags: Flags = {
    force: false,
    yes: false,
    isAgentReportRequested: false,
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
        flags.isAgentReportRequested = true;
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
      case '--force':
        flags.force = true;
        index += 1;
        break;
      case '--out': {
        const isOutFolderMissing = nextToken == null || nextToken.startsWith('--');

        if (isOutFolderMissing) {
          throw usageError('--out needs a folder path.');
        }

        flags.outFolder = nextToken;
        index += 2;
        break;
      }
      case '--config': {
        const isSettingsPathMissing = nextToken == null || nextToken.startsWith('--');

        if (isSettingsPathMissing) {
          throw usageError('--config needs a path.');
        }

        flags.settingsPath = nextToken;
        index += 2;
        break;
      }
      case '--platform': {
        const platform = parsePlatform(nextToken);
        const isPlatformMissing = platform == null;

        if (isPlatformMissing) {
          throw usageError('--platform needs ios or android.');
        }

        flags.platform = platform;
        index += 2;
        break;
      }
      case '--version-code': {
        const isWholeNumber = nextToken != null && isOnlyDigits(nextToken);

        if (!isWholeNumber) {
          throw usageError('--version-code needs a whole number.');
        }

        flags.versionCode = nextToken;
        index += 2;
        break;
      }
      case '--from-track': {
        const isTrackMissing = nextToken == null || nextToken.startsWith('--');

        if (isTrackMissing) {
          throw usageError('--from-track needs a Play track name.');
        }

        flags.fromTrack = nextToken;
        index += 2;
        break;
      }
      case '--aab': {
        const isAabPathMissing = nextToken == null || nextToken.startsWith('--');

        if (isAabPathMissing) {
          throw usageError('--aab needs a path.');
        }

        flags.aabPath = nextToken;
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
  const isBuild = command == 'build';
  const isUpload = command == 'upload';
  const isShareCommand = command == 'share';
  const isPricesCommand = command == 'prices';
  const isSubmitCommand = command == 'submit';
  const isReleaseCommand = command == 'release';
  const isReviewsCommand = command == 'reviews';
  const isRolloutCommand = command == 'rollout';
  const isPlanCommand = command == 'plan';
  const isSyncCommand = command == 'sync';
  const isSnapshotCommand = command == 'snapshot';
  const isAdoptCommand = command == 'adopt';
  const isTestFlightCommand = command == 'testflight';
  const isTeamCommand = command == 'team';
  const isReportsCommand = command == 'reports';
  const isCredentialsCommand = command == 'credentials';
  const isMigrateCommand = command == 'migrate';
  const canPrintAgentReport =
    command == 'doctor' ||
    isShareCommand ||
    isPricesCommand ||
    isSubmitCommand ||
    isReleaseCommand ||
    isReviewsCommand ||
    isStatusCommand ||
    isRolloutCommand ||
    isPlanCommand ||
    isSyncCommand ||
    isSnapshotCommand ||
    isAdoptCommand ||
    isTestFlightCommand ||
    isTeamCommand ||
    isReportsCommand ||
    isCredentialsCommand ||
    isMigrateCommand;
  const canPreviewDryRun = isBuild || isUpload || isSyncCommand || isMigrateCommand;
  const canSkipConfirmation =
    isBuild ||
    isUpload ||
    isShareCommand ||
    isSubmitCommand ||
    isReleaseCommand ||
    isReviewsCommand ||
    isRolloutCommand ||
    isSyncCommand ||
    isSnapshotCommand ||
    isAdoptCommand ||
    isTestFlightCommand ||
    isCredentialsCommand;
  const canPickPlatform =
    isBuild ||
    isUpload ||
    isPricesCommand ||
    isSubmitCommand ||
    isReleaseCommand ||
    isReviewsCommand ||
    isRolloutCommand;
  const canPickVersionCode = isSubmitCommand || isRolloutCommand;
  const hasPlatform = flags.platform != null;
  const hasVersionCode = flags.versionCode != null;
  const isRolloutChange = rolloutAction != null && rolloutAction != 'status';

  const isAgentReportUnavailable = flags.isAgentReportRequested && !canPrintAgentReport;

  if (isAgentReportUnavailable) {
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
    throw usageError(
      '--platform is only available for build, upload, prices, submit, release, reviews, and rollout.',
    );
  }

  const isDryRunUnavailable = flags.dryRun && !canPreviewDryRun;

  if (isDryRunUnavailable) {
    throw usageError('--dry-run is only available for build, upload, sync, and migrate.');
  }

  const isForceUnavailable = flags.force && !isMigrateCommand;

  if (isForceUnavailable) {
    throw usageError('--force is only available for migrate.');
  }

  const isOutFolderUnavailable = flags.outFolder != null && !isMigrateCommand;

  if (isOutFolderUnavailable) {
    throw usageError('--out is only available for migrate.');
  }

  const isVersionCodeUnavailable = hasVersionCode && !canPickVersionCode;

  if (isVersionCodeUnavailable) {
    throw usageError('--version-code is only available for submit and rollout.');
  }

  const isFromTrackUnavailable = flags.fromTrack != null && !isSubmitCommand;

  if (isFromTrackUnavailable) {
    throw usageError('--from-track is only available for submit.');
  }

  const isAabUnavailable = flags.aabPath != null && !isShareCommand;

  if (isAabUnavailable) {
    throw usageError('--aab is only available for share.');
  }

  const isYesUnavailable = flags.yes && !canSkipConfirmation;

  if (isYesUnavailable) {
    throw usageError(
      '--yes is only available for build, upload, share, submit, release, reviews, rollout, sync, snapshot, adopt, testflight, and credentials.',
    );
  }

  const isPlatformMissingForChange = isRolloutChange && !hasPlatform;

  if (isPlatformMissingForChange) {
    throw usageError('--platform is required to change a rollout.');
  }
}

function parsePlatform(platformToken: string | undefined): Platform | null {
  switch (platformToken) {
    case 'ios':
    case 'android':
      return platformToken;
    default:
      return null;
  }
}

function describeUsage(): string {
  return `launch — publish mobile apps with as little store UI as possible

Commands:
  init            Write launch.config.ts and save store credentials
  doctor          Check tools, credentials, and App Store prerequisites
  build           Build and sign a local IPA or AAB without uploading
  upload          Build, sign, and upload to TestFlight and the Play internal track
  share           Upload an AAB to Play internal app sharing and print its install link
  prices <amount> <code>  List the price in every region (iOS: territory USA; Android: currency USD)
  submit          Send the iOS build to App Review; promote the Play build to its track
  release         Publish an approved iOS version that waits for you (manual release)
  reviews list    List the newest customer reviews (Play: only the last week)
  reviews get <id> Show one review and its reply
  reviews reply <id> "<reply>"  Publish or replace the reply to a review
  status          Show the last upload
  plan            Show what sync would change in the stores (read-only)
  sync            Apply launch.config.ts store settings after one confirmation
  snapshot list   List the store states sync saved before it wrote (.launch/snapshots)
  snapshot diff <id>    Show what restoring a snapshot would change (read-only)
  snapshot restore <id> Put a snapshot back after one confirmation
  adopt           Pull live store settings into launch.config.ts after one confirmation
  testflight status   Show beta review and what to test for the build in launch.config.ts
  testflight submit   Set what to test, add the build to groups, and send it to beta review
  testflight feedback List the newest tester screenshots and crash reports
  testflight crash-log <id> Show the crash log of one feedback
  team users      List App Store Connect team members and their roles
  team sandbox-testers  List sandbox Apple Accounts for in-app purchase tests
  reports sales <YYYY-MM-DD|YYYY-MM|YYYY>  Download a sales summary (needs ios.vendorNumber)
  reports finance <YYYY-MM>  Download the finance report for an Apple fiscal month
  reports vitals        Daily Play crash and ANR rates for the last 28 days
  credentials certificates list|create  List Apple certificates, or make a new one with its profile
  credentials certificates revoke <id>  Revoke an Apple certificate
  credentials profiles list|create      List profiles, or make a new App Store profile
  credentials profiles delete <id>      Delete a provisioning profile
  credentials devices list              List registered test devices
  credentials devices register <name> <udid>  Register an iOS test device
  credentials devices disable <id>      Disable a device (Apple has no delete)
  credentials keystore status|create    Show or make the Play upload keystore (keychain)
  credentials keystore import <file>    Save an existing upload keystore in the keychain
  rollout status  Read live phased-release or Play track state
  rollout hold    Pause an Apple phased release or halt a Play rollout
  rollout resume  Resume a paused or halted rollout
  rollout complete Release to all users now
  rollout schedule Start Apple's seven-day phased release (Play: manual blocker)
  migrate eas|fastlane  Write launch.config.ts from an EAS or fastlane setup (no secrets copied)

Flags:
  --config <path>       Use another launch.config.ts
  --platform ios|android Build, upload, price, submit, release, review, or roll out one platform
  -y, --yes             Skip confirmation prompts (build, upload, share, submit, release, reviews, rollout, sync, snapshot, adopt, testflight, credentials)
  --json                Machine-readable output (doctor, share, prices, submit, release, reviews, status, rollout, plan, sync, snapshot, adopt, testflight, team, reports, credentials, migrate)
  --live                Read live store state (status only)
  --readiness           List remaining manual blockers (status only)
  --dry-run             Preview without writing (build, upload, sync, migrate)
  --version-code <n>    Target one Play release (submit, rollout)
  --from-track <name>   Promote from this Play track, not internal (submit)
  --aab <path>          Share this AAB instead of building one (share)
  --out <dir>           Write the migrated files to this folder (migrate)
  --force               Replace an existing launch.config.ts (migrate)

One-time UI: create an ASC API key, create the App Store app record, accept agreements/tax/banking.
`;
}

function loadPackageVersion(): string {
  const packagePath = fileURLToPath(new URL('../../package.json', import.meta.url));
  const packageFile = readFileSync(packagePath, 'utf8');
  const fields = requireFields(parseDocument(packageFile, 'package.json'), 'package.json');
  const version = pickString(fields, 'version');
  const hasVersion = version != null;

  if (!hasVersion) {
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

function isOnlyDigits(token: string): boolean {
  const hasCharacters = token.length > 0;

  if (!hasCharacters) {
    return false;
  }

  for (const character of token) {
    const isDigit = character >= '0' && character <= '9';

    if (!isDigit) {
      return false;
    }
  }

  return true;
}
