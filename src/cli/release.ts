import { parseArgs } from 'node:util';

import { loadLaunchSettings } from '#src/settings/launch-settings';
import type { Platform } from '#src/settings/launch-settings';
import { releaseApp, type AppRelease, type ReleaseDependencies } from '#src/release/release';
import { parsePlatformFlag } from '#src/cli/command-arguments';
import { pickPlatforms } from '#src/settings/platforms';
import { type CommandReport, runReportedCommand } from '#src/cli/command-report';
import type { CliUi } from '#src/cli/ui';

export interface ReleaseCommandRequest {
  ui: CliUi;
  out?: (message: string) => void;
  settingsPath?: string | undefined;
  platform?: Platform | undefined;
  yes: boolean;
  isAgentReportRequested?: boolean;
  dependencies?: ReleaseDependencies;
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

export function runReleaseCommand(releaseCommand: ReleaseCommandRequest): Promise<void> {
  return runReportedCommand('release', releaseCommand, releaseApps);
}

async function releaseApps(releaseCommand: ReleaseCommandRequest): Promise<CommandReport> {
  const settings = await loadLaunchSettings(releaseCommand.settingsPath);
  const platforms = pickPlatforms(settings, releaseCommand.platform);

  releaseCommand.ui.intro('launch release');

  const appReleases: AppRelease[] = [];

  // Each store write finishes before the next platform starts.
  for (const platform of platforms) {
    // biome-ignore lint/performance/noAwaitInLoops: store writes are intentionally sequential.
    const appRelease = await releaseApp({
      settings,
      platform,
      approval: {
        yes: releaseCommand.yes,
        confirmation: releaseCommand.ui,
      },
      dependencies: releaseCommand.dependencies,
    });

    appReleases.push(appRelease);
  }

  appReleases.forEach(function printAppRelease(appRelease) {
    releaseCommand.ui.step(appRelease.platform);
    appRelease.details.forEach(function printDetail(detail) {
      releaseCommand.ui.step(`  - ${detail}`);
    });
  });

  const hasReleasedApp = appReleases.some(function wasReleased(appRelease) {
    return appRelease.released;
  });

  let closingLine = 'Nothing was released.';

  if (hasReleasedApp) {
    closingLine = 'Released. Run launch status --live to follow the rollout.';
  }

  return { agentFields: { releases: appReleases }, noteTitle: null, noteLines: [], closingLine };
}
