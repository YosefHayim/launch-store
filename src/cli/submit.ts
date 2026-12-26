import { parseArgs } from 'node:util';

import { loadLaunchSettings } from '#src/settings/launch-settings';
import type { Platform } from '#src/settings/launch-settings';
import { submitApp, type AppSubmission, type SubmitDependencies } from '#src/release/submit';
import { parsePlatformFlag, parseVersionCodeFlag } from '#src/cli/command-arguments';
import { pickPlatforms } from '#src/cli/upload';
import { type CliUi, printAgentReport } from '#src/cli/ui';

export interface SubmitCommandRequest {
  ui: CliUi;
  out?: (message: string) => void;
  settingsPath?: string | undefined;
  platform?: Platform | undefined;
  versionCode?: string | undefined;
  fromTrack?: string | undefined;
  yes: boolean;
  isAgentReportRequested?: boolean;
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

export async function runSubmitCommand(request: SubmitCommandRequest): Promise<void> {
  const settings = await loadLaunchSettings(request.settingsPath);
  const out = request.out ?? console.log;
  const platforms = pickPlatforms(settings, request.platform);
  const isAgentReportRequested = request.isAgentReportRequested == true;
  const submitDependencies: SubmitDependencies = {};
  const versionCode = request.versionCode;
  const hasVersionCode = versionCode != null;

  if (hasVersionCode) {
    submitDependencies.playVersionCode = versionCode;
  }

  const fromTrack = request.fromTrack;
  const hasFromTrack = fromTrack != null;

  if (hasFromTrack) {
    submitDependencies.playFromTrack = fromTrack;
  }

  if (!isAgentReportRequested) {
    request.ui.intro('launch submit');
  }

  const appSubmissions: AppSubmission[] = [];

  // Each store write finishes before the next platform starts.
  for (const platform of platforms) {
    // biome-ignore lint/performance/noAwaitInLoops: store writes are intentionally sequential.
    const appSubmission = await submitApp(
      settings,
      platform,
      { yes: request.yes, confirmation: request.ui },
      submitDependencies,
    );

    appSubmissions.push(appSubmission);
  }

  if (isAgentReportRequested) {
    printAgentReport(out, 'submit', { submissions: appSubmissions });

    return;
  }

  appSubmissions.forEach(function printAppSubmission(appSubmission) {
    request.ui.step(appSubmission.platform);
    appSubmission.details.forEach(function printDetail(detail) {
      request.ui.step(`  - ${detail}`);
    });
  });
  request.ui.outro(
    'Submitted. Run launch status --live to follow review, and launch release when an approved manual-release version waits.',
  );
}
