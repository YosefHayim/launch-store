import { parseArgs } from 'node:util';

import { loadLaunchSettings } from '#src/settings/launch-settings';
import type { Platform } from '#src/settings/launch-settings';
import { releaseApp, type AppRelease } from '#src/release/release';
import { parsePlatformFlag } from '#src/cli/command-arguments';
import { pickPlatforms } from '#src/cli/upload';
import { type CliUi, printAgentReport } from '#src/cli/ui';

export interface ReleaseCommandRequest {
  ui: CliUi;
  out?: (message: string) => void;
  settingsPath?: string | undefined;
  platform?: Platform | undefined;
  yes: boolean;
  isAgentReportRequested?: boolean;
}

export function parseReleaseArguments(commandArguments: string[]) {
  const { values: flags } = parseArgs({
    args: commandArguments,
    options: {
      config: { type: 'string' },
      platform: { type: 'string' },
      yes: { type: 'boolean', short: 'y', default: false },
      json: { type: 'boolean', default: false },
    },
  });

  return {
    settingsPath: flags.config,
    platform: parsePlatformFlag(flags.platform),
    yes: flags.yes,
    isAgentReportRequested: flags.json,
  };
}

export async function runReleaseCommand(request: ReleaseCommandRequest): Promise<void> {
  const settings = await loadLaunchSettings(request.settingsPath);
  const out = request.out ?? console.log;
  const platforms = pickPlatforms(settings, request.platform);
  const isAgentReportRequested = request.isAgentReportRequested == true;

  if (!isAgentReportRequested) {
    request.ui.intro('launch release');
  }

  const appReleases: AppRelease[] = [];

  // Each store write finishes before the next platform starts.
  for (const platform of platforms) {
    // biome-ignore lint/performance/noAwaitInLoops: store writes are intentionally sequential.
    const appRelease = await releaseApp(settings, platform, {
      yes: request.yes,
      confirmation: request.ui,
    });

    appReleases.push(appRelease);
  }

  if (isAgentReportRequested) {
    printAgentReport(out, 'release', { releases: appReleases });

    return;
  }

  appReleases.forEach(function printAppRelease(appRelease) {
    request.ui.step(appRelease.platform);
    appRelease.details.forEach(function printDetail(detail) {
      request.ui.step(`  - ${detail}`);
    });
  });

  const hasReleasedApp = appReleases.some(function wasReleased(appRelease) {
    return appRelease.released;
  });

  if (!hasReleasedApp) {
    request.ui.outro('Nothing was released.');

    return;
  }

  request.ui.outro('Released. Run launch status --live to follow the rollout.');
}
