import { loadLaunchSettings } from '#src/settings/launch-settings';
import type { Platform } from '#src/settings/launch-settings';
import { releaseApp, type AppRelease, type ReleaseDependencies } from '#src/release/release';
import { pickPlatforms } from '#src/cli/ship';
import { type CliUi, printAgentReport } from '#src/cli/ui';

export interface ReleaseCommandRequest {
  ui: CliUi;
  out?: (message: string) => void;
  settingsPath?: string | undefined;
  platform?: Platform | undefined;
  versionCode?: string | undefined;
  fromTrack?: string | undefined;
  yes: boolean;
  isAgentReportRequested?: boolean;
}

export async function runReleaseCommand(request: ReleaseCommandRequest): Promise<void> {
  const settings = await loadLaunchSettings(request.settingsPath);
  const out = request.out ?? console.log;
  const platforms = pickPlatforms(settings, request.platform);
  const isAgentReportRequested = request.isAgentReportRequested == true;
  const releaseDependencies: ReleaseDependencies = {};
  const versionCode = request.versionCode;
  const hasVersionCode = versionCode != null;

  if (hasVersionCode) {
    releaseDependencies.playVersionCode = versionCode;
  }

  const fromTrack = request.fromTrack;
  const hasFromTrack = fromTrack != null;

  if (hasFromTrack) {
    releaseDependencies.playFromTrack = fromTrack;
  }

  if (!isAgentReportRequested) {
    request.ui.intro('launch release');
  }

  const appReleases: AppRelease[] = [];

  // Each store write finishes before the next platform starts.
  for (const platform of platforms) {
    // biome-ignore lint/performance/noAwaitInLoops: store writes are intentionally sequential.
    const appRelease = await releaseApp(
      settings,
      platform,
      { yes: request.yes, confirmation: request.ui },
      releaseDependencies,
    );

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
  request.ui.outro('Released. Run launch status --live to follow review and rollout.');
}
