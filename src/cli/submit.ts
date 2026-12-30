import { parseArgs } from 'node:util';

import { loadLaunchSettings } from '#src/settings/launch-settings';
import type { Platform } from '#src/settings/launch-settings';
import { submitApp, type AppSubmission, type SubmitDependencies } from '#src/release/submit';
import { parsePlatformFlag, parseVersionCodeFlag, usageError } from '#src/cli/command-arguments';
import { pickPlatforms } from '#src/cli/upload';
import { type CliUi, printAgentReport } from '#src/cli/ui';
import { pickErrorMessage } from '#src/unknown-fields';

export interface SubmitCommandRequest {
  ui: CliUi;
  out?: (message: string) => void;
  settingsPath?: string | undefined;
  platform?: Platform | undefined;
  versionCode?: string | undefined;
  fromTrack?: string | undefined;
  yes: boolean;
  isAgentReportRequested?: boolean;
  dependencies?: SubmitDependencies;
}

export function parseSubmitArguments(commandArguments: string[]) {
  const { values: flags } = parseArgs({
    args: commandArguments,
    options: {
      config: { type: 'string' },
      platform: { type: 'string' },
      'version-code': { type: 'string' },
      'from-track': { type: 'string' },
      yes: { type: 'boolean', short: 'y', default: false },
      json: { type: 'boolean', default: false },
    },
  });

  return {
    settingsPath: flags.config,
    platform: parsePlatformFlag(flags.platform),
    versionCode: parseVersionCodeFlag(flags['version-code']),
    fromTrack: flags['from-track'],
    yes: flags.yes,
    isAgentReportRequested: flags.json,
  };
}

export async function runSubmitCommand(submitCommand: SubmitCommandRequest): Promise<void> {
  const settings = await loadLaunchSettings(submitCommand.settingsPath);
  const out = submitCommand.out ?? console.log;
  const platforms = pickPlatforms(settings, submitCommand.platform);
  const isAgentReportRequested = submitCommand.isAgentReportRequested == true;
  const submitDependencies: SubmitDependencies = { ...submitCommand.dependencies };
  const versionCode = submitCommand.versionCode;
  const fromTrack = submitCommand.fromTrack;
  const hasPlayFlag = versionCode != null || fromTrack != null;

  if (hasPlayFlag && !platforms.includes('android')) {
    throw usageError('--version-code and --from-track are for Android; this run submits only iOS.');
  }

  if (versionCode != null) {
    submitDependencies.playVersionCode = versionCode;
  }

  if (fromTrack != null) {
    submitDependencies.playFromTrack = fromTrack;
  }

  if (!isAgentReportRequested) {
    submitCommand.ui.intro('launch submit');
  }

  const appSubmissions: AppSubmission[] = [];

  // Each store write finishes before the next platform starts.
  for (const platform of platforms) {
    try {
      // biome-ignore lint/performance/noAwaitInLoops: store writes are intentionally sequential.
      const appSubmission = await submitApp({
        settings,
        platform,
        approval: { yes: submitCommand.yes, confirmation: submitCommand.ui },
        dependencies: submitDependencies,
      });

      appSubmissions.push(appSubmission);
    } catch (error) {
      const isFirstPlatform = appSubmissions.length == 0;

      if (isFirstPlatform) {
        throw error;
      }

      if (isAgentReportRequested) {
        printAgentReport(out, 'submit', {
          submissions: appSubmissions,
          failed: { platform, message: pickErrorMessage(error) },
        });

        throw error;
      }

      printAppSubmissions(submitCommand.ui, appSubmissions);
      submitCommand.ui.outro(
        `Stopped at ${platform}. What launch did before that is listed above.`,
      );

      throw error;
    }
  }

  if (isAgentReportRequested) {
    printAgentReport(out, 'submit', { submissions: appSubmissions });

    return;
  }

  printAppSubmissions(submitCommand.ui, appSubmissions);

  const hasSubmittedApp = appSubmissions.some(function wasSubmitted(appSubmission) {
    return appSubmission.submitted;
  });

  if (!hasSubmittedApp) {
    submitCommand.ui.outro('Nothing was submitted.');

    return;
  }

  submitCommand.ui.outro(
    'Submitted. Run launch status --live to follow review, and launch release when an approved manual-release version waits.',
  );
}

function printAppSubmissions(ui: CliUi, appSubmissions: readonly AppSubmission[]): void {
  for (const appSubmission of appSubmissions) {
    ui.step(appSubmission.platform);

    for (const detail of appSubmission.details) {
      ui.step(`  - ${detail}`);
    }
  }
}
