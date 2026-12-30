// launch testflight shows the beta review state of the build launch.config.ts names,
// submits it to TestFlight after one confirmation, and reads what testers sent back.

import { parseArgs } from 'node:util';

import { findApp } from '#src/apple/apps';
import {
  getBetaCrashLog,
  listBetaFeedback,
  type BetaFeedback,
} from '#src/apple/testflight/feedback';
import {
  getTestFlightStatus,
  submitToTestFlight,
  type TestFlightStatus,
  type TestFlightSubmission,
} from '#src/apple/testflight/submit';
import { confirmChange } from '#src/confirm-change';
import { requireUploadedBuild } from '#src/release/build-numbers';
import {
  loadLaunchSettings,
  requireIosApp,
  type LaunchSettings,
} from '#src/settings/launch-settings';
import type { IosAppSettings } from '#src/settings/ios-app';
import { createStoreAccess, type StoreAccess } from '#src/store-sync/store-surface';
import { rejectExtraWords, usageError } from '#src/cli/command-arguments';
import { type CommandReport, runReportedCommand } from '#src/cli/command-report';
import type { CliUi } from '#src/cli/ui';

/** What launch testflight does: show status, submit the build, list feedback, or show a crash log. */
export type TestFlightTask =
  | TestFlightBuildTask
  | TestFlightFeedbackListing
  | TestFlightCrashLogLookup;

interface TestFlightBuildTask {
  action: 'status' | 'submit';
}

interface TestFlightFeedbackListing {
  action: 'feedback';
}

interface TestFlightCrashLogLookup {
  action: 'crash-log';
  feedbackId: string;
}

export interface TestFlightCommandRequest {
  ui: CliUi;
  out?: (message: string) => void;
  testflightTask: TestFlightTask;
  yes: boolean;
  isAgentReportRequested?: boolean;
  settings?: LaunchSettings;
  settingsPath?: string | undefined;
  storeAccess?: StoreAccess;
}

export function parseTestFlightArguments(commandArguments: string[]) {
  const { values: flags, positionals: words } = parseArgs({
    args: commandArguments,
    allowPositionals: true,
    options: {
      config: { type: 'string' },
      yes: { type: 'boolean', short: 'y', default: false },
      json: { type: 'boolean', default: false },
    },
  });

  return {
    testflightTask: parseTestFlightTask(words),
    settingsPath: flags.config,
    yes: flags.yes,
    isAgentReportRequested: flags.json,
  };
}

function parseTestFlightTask(words: readonly string[]): TestFlightTask {
  const [action, feedbackId] = words;

  switch (action) {
    case 'status':
    case 'submit':
    case 'feedback':
      rejectExtraWords(words, 1);

      return { action };
    case 'crash-log':
      rejectExtraWords(words, 2);

      if (feedbackId == null) {
        throw usageError(
          'testflight crash-log needs a feedback ID from launch testflight feedback.',
        );
      }

      return { action, feedbackId };
    default:
      throw usageError('testflight needs status, submit, feedback, or crash-log.');
  }
}

export function runTestFlightCommand(testFlightCommand: TestFlightCommandRequest): Promise<void> {
  return runReportedCommand('testflight', testFlightCommand, runTestFlightTask);
}

async function runTestFlightTask(
  testFlightCommand: TestFlightCommandRequest,
): Promise<CommandReport> {
  const settings =
    testFlightCommand.settings ?? (await loadLaunchSettings(testFlightCommand.settingsPath));
  const iosApp = requireIosApp(settings);
  const storeAccess = testFlightCommand.storeAccess ?? createStoreAccess();
  const testflightTask = testFlightCommand.testflightTask;

  testFlightCommand.ui.intro('launch testflight');

  const client = await storeAccess.getAppleClient();

  switch (testflightTask.action) {
    case 'status': {
      const appleApp = await findApp(client, iosApp.bundleId);
      const build = await requireUploadedBuild({ client, appId: appleApp.id, iosApp, settings });
      const testflightStatus = await getTestFlightStatus(client, build.id);

      return {
        agentFields: { testflightStatus },
        noteTitle: build.label,
        noteLines: listTestFlightStatusLines(testflightStatus),
        closingLine: 'Read only.',
      };
    }
    case 'submit': {
      const appleApp = await findApp(client, iosApp.bundleId);
      const build = await requireUploadedBuild({ client, appId: appleApp.id, iosApp, settings });

      await confirmChange(
        { yes: testFlightCommand.yes, confirmation: testFlightCommand.ui },
        describeSubmitQuestion(iosApp, build.label),
      );

      const testflightSubmission = await submitToTestFlight({
        client,
        appId: appleApp.id,
        buildId: build.id,
        testflightSettings: iosApp.testflight,
      });

      return {
        agentFields: { testflightSubmission },
        noteTitle: build.label,
        noteLines: listTestFlightSubmissionLines(testflightSubmission),
        closingLine: 'Check beta review with launch testflight status.',
      };
    }
    case 'feedback': {
      const appleApp = await findApp(client, iosApp.bundleId);
      const betaFeedback = await listBetaFeedback(client, appleApp.id);

      if (betaFeedback.length == 0) {
        return {
          agentFields: { betaFeedback },
          noteTitle: null,
          noteLines: [],
          closingLine: 'No tester feedback yet.',
        };
      }

      const feedbackSummaries = betaFeedback.map(describeBetaFeedback);

      return {
        agentFields: { betaFeedback },
        noteTitle: `${betaFeedback.length} newest feedback`,
        noteLines: [feedbackSummaries.join('\n\n')],
        closingLine: 'Show a crash log with launch testflight crash-log <feedback id>.',
      };
    }
    case 'crash-log': {
      const crashLog = await getBetaCrashLog(client, testflightTask.feedbackId);

      return {
        agentFields: { feedbackId: testflightTask.feedbackId, crashLog },
        plainLines: [crashLog],
        noteTitle: null,
        noteLines: [],
        closingLine: 'Read only.',
      };
    }
  }
}

function describeSubmitQuestion(iosApp: IosAppSettings, buildLabel: string): string {
  const questionLines = [`Submit ${buildLabel} to TestFlight beta review?`];
  const testflightSettings = iosApp.testflight;
  const whatToTest = testflightSettings?.whatToTest;

  if (whatToTest != null) {
    questionLines.push(`What to test: ${Object.keys(whatToTest).join(', ')}`);
  }

  const groupNames = testflightSettings?.groups;

  if (groupNames != null) {
    questionLines.push(`Groups that get the build: ${groupNames.join(', ')}`);
  }

  return questionLines.join('\n');
}

function listTestFlightStatusLines(testflightStatus: TestFlightStatus): string[] {
  // Local consts let TypeScript narrow each field through the named checks below.
  const { betaReviewState: betaReviewStatus, submittedAt, whatToTest } = testflightStatus;
  const statusLines: string[] = [];

  if (betaReviewStatus != null) {
    statusLines.push(`Beta review: ${betaReviewStatus}`);
  } else {
    statusLines.push('Beta review: not submitted. Run launch testflight submit.');
  }

  if (submittedAt != null) {
    statusLines.push(`Submitted: ${submittedAt}`);
  }

  for (const [locale, notes] of Object.entries(whatToTest)) {
    statusLines.push(`What to test (${locale}): ${notes}`);
  }

  return statusLines;
}

function listTestFlightSubmissionLines(testflightSubmission: TestFlightSubmission): string[] {
  const {
    updatedWhatToTestLocales,
    addedGroupNames,
    betaReviewState: betaReviewStatus,
    isAlreadySubmitted,
  } = testflightSubmission;
  const submissionLines: string[] = [];

  if (updatedWhatToTestLocales.length > 0) {
    submissionLines.push(`Updated what to test: ${updatedWhatToTestLocales.join(', ')}`);
  }

  if (addedGroupNames.length > 0) {
    submissionLines.push(`Groups: ${addedGroupNames.join(', ')}`);
  }

  if (isAlreadySubmitted) {
    submissionLines.push(`Already in beta review: ${betaReviewStatus}`);
  } else {
    submissionLines.push(`Sent to beta review: ${betaReviewStatus}`);
  }

  return submissionLines;
}

function describeBetaFeedback(feedback: BetaFeedback): string {
  // Local consts let TypeScript narrow each field through the named checks below.
  const { id, kind, createdAt, comment, tester, screenshotUrls } = feedback;
  const headerParts = [id, kind];

  if (createdAt != null) {
    headerParts.push(createdAt);
  }

  const testerEmail = tester.email;

  if (testerEmail != null) {
    headerParts.push(testerEmail);
  }

  const deviceModel = tester.deviceModel;

  if (deviceModel != null) {
    headerParts.push(deviceModel);
  }

  const feedbackLines = [headerParts.join('  ')];

  if (comment != null) {
    feedbackLines.push(comment);
  }

  for (const screenshotUrl of screenshotUrls) {
    feedbackLines.push(`Screenshot: ${screenshotUrl}`);
  }

  return feedbackLines.join('\n');
}
