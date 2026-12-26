// launch testflight shows the beta review state of the build launch.config.ts names,
// submits it to TestFlight after one confirmation, and reads what testers sent back.

import { parseArgs } from 'node:util';

import {
  getBetaCrashLog,
  getTestFlightStatus,
  listBetaFeedback,
  submitToTestFlight,
  type BetaFeedback,
  type TestFlightStatus,
  type TestFlightSubmission,
} from '#src/apple/testflight';
import { confirmChange } from '#src/confirm-change';
import { requireUploadedBuild } from '#src/release/build-numbers';
import {
  loadLaunchSettings,
  requireIosApp,
  type IosAppSettings,
  type LaunchSettings,
} from '#src/settings/launch-settings';
import { createStoreAccess, type StoreAccess } from '#src/store-sync/store-surface';
import { rejectExtraWords, usageError } from '#src/cli/command-arguments';
import { type CliUi, printAgentReport } from '#src/cli/ui';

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

export async function runTestFlightCommand(request: TestFlightCommandRequest): Promise<void> {
  const settings = request.settings ?? (await loadLaunchSettings(request.settingsPath));
  const iosApp = requireIosApp(settings);
  const out = request.out ?? console.log;
  const isAgentReportRequested = request.isAgentReportRequested == true;
  const storeAccess = request.storeAccess ?? createStoreAccess();
  const testflightTask = request.testflightTask;

  if (!isAgentReportRequested) {
    request.ui.intro('launch testflight');
  }

  const client = await storeAccess.getAppleClient();

  switch (testflightTask.action) {
    case 'status': {
      const appleApp = await client.findApp(iosApp.bundleId);
      const build = await requireUploadedBuild(client, appleApp.id, iosApp, settings);
      const testflightStatus = await getTestFlightStatus(client, build.id);

      if (isAgentReportRequested) {
        printAgentReport(out, 'testflight', { testflightStatus });

        return;
      }

      request.ui.note(describeTestFlightStatus(testflightStatus), build.label);
      request.ui.outro('Read only.');

      return;
    }
    case 'submit': {
      const appleApp = await client.findApp(iosApp.bundleId);
      const build = await requireUploadedBuild(client, appleApp.id, iosApp, settings);

      await confirmChange(
        { yes: request.yes, confirmation: request.ui },
        describeSubmitQuestion(iosApp, build.label),
      );

      const testflightSubmission = await submitToTestFlight(
        client,
        appleApp.id,
        build.id,
        iosApp.testflight,
      );

      if (isAgentReportRequested) {
        printAgentReport(out, 'testflight', { testflightSubmission });

        return;
      }

      request.ui.note(describeTestFlightSubmission(testflightSubmission), build.label);
      request.ui.outro('Check beta review with launch testflight status.');

      return;
    }
    case 'feedback': {
      const appleApp = await client.findApp(iosApp.bundleId);
      const betaFeedback = await listBetaFeedback(client, appleApp.id);

      if (isAgentReportRequested) {
        printAgentReport(out, 'testflight', { betaFeedback });

        return;
      }

      const hasNoFeedback = betaFeedback.length == 0;

      if (hasNoFeedback) {
        request.ui.outro('No tester feedback yet.');

        return;
      }

      request.ui.note(
        betaFeedback.map(describeBetaFeedback).join('\n\n'),
        `${betaFeedback.length} newest feedback`,
      );
      request.ui.outro('Show a crash log with launch testflight crash-log <feedback id>.');

      return;
    }
    case 'crash-log': {
      const crashLog = await getBetaCrashLog(client, testflightTask.feedbackId);

      if (isAgentReportRequested) {
        printAgentReport(out, 'testflight', { feedbackId: testflightTask.feedbackId, crashLog });

        return;
      }

      out(crashLog);
      request.ui.outro('Read only.');

      return;
    }
  }
}

function describeSubmitQuestion(iosApp: IosAppSettings, buildLabel: string): string {
  const questionLines = [`Submit ${buildLabel} to TestFlight beta review?`];
  const testflightSettings = iosApp.testflight;
  const whatToTest = testflightSettings?.whatToTest;
  const hasWhatToTest = whatToTest != null;

  if (hasWhatToTest) {
    questionLines.push(`What to test: ${Object.keys(whatToTest).join(', ')}`);
  }

  const groupNames = testflightSettings?.groups;
  const hasGroupNames = groupNames != null;

  if (hasGroupNames) {
    questionLines.push(`Groups that get the build: ${groupNames.join(', ')}`);
  }

  return questionLines.join('\n');
}

function describeTestFlightStatus(testflightStatus: TestFlightStatus): string {
  // Local consts let TypeScript narrow each field through the named checks below.
  const { betaReviewState: betaReviewStatus, submittedAt, whatToTest } = testflightStatus;
  const statusLines: string[] = [];
  const isSubmitted = betaReviewStatus != null;

  if (isSubmitted) {
    statusLines.push(`Beta review: ${betaReviewStatus}`);
  } else {
    statusLines.push('Beta review: not submitted. Run launch testflight submit.');
  }

  const hasSubmittedAt = submittedAt != null;

  if (hasSubmittedAt) {
    statusLines.push(`Submitted: ${submittedAt}`);
  }

  for (const [locale, notes] of Object.entries(whatToTest)) {
    statusLines.push(`What to test (${locale}): ${notes}`);
  }

  return statusLines.join('\n');
}

function describeTestFlightSubmission(testflightSubmission: TestFlightSubmission): string {
  const {
    updatedWhatToTestLocales,
    addedGroupNames,
    betaReviewState: betaReviewStatus,
    isAlreadySubmitted,
  } = testflightSubmission;
  const submissionLines: string[] = [];
  const hasUpdatedWhatToTest = updatedWhatToTestLocales.length > 0;

  if (hasUpdatedWhatToTest) {
    submissionLines.push(`Updated what to test: ${updatedWhatToTestLocales.join(', ')}`);
  }

  const hasAddedGroups = addedGroupNames.length > 0;

  if (hasAddedGroups) {
    submissionLines.push(`Groups: ${addedGroupNames.join(', ')}`);
  }

  if (isAlreadySubmitted) {
    submissionLines.push(`Already in beta review: ${betaReviewStatus}`);
  } else {
    submissionLines.push(`Sent to beta review: ${betaReviewStatus}`);
  }

  return submissionLines.join('\n');
}

function describeBetaFeedback(feedback: BetaFeedback): string {
  // Local consts let TypeScript narrow each field through the named checks below.
  const { id, kind, createdAt, comment, tester, screenshotUrls } = feedback;
  const headerParts = [id, kind];
  const hasCreatedAt = createdAt != null;

  if (hasCreatedAt) {
    headerParts.push(createdAt);
  }

  const testerEmail = tester.email;
  const hasTesterEmail = testerEmail != null;

  if (hasTesterEmail) {
    headerParts.push(testerEmail);
  }

  const deviceModel = tester.deviceModel;
  const hasDeviceModel = deviceModel != null;

  if (hasDeviceModel) {
    headerParts.push(deviceModel);
  }

  const feedbackLines = [headerParts.join('  ')];
  const hasComment = comment != null;

  if (hasComment) {
    feedbackLines.push(comment);
  }

  for (const screenshotUrl of screenshotUrls) {
    feedbackLines.push(`Screenshot: ${screenshotUrl}`);
  }

  return feedbackLines.join('\n');
}
