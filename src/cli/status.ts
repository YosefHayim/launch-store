import { loadConfig } from '../launch-settings.ts';
import { readLiveStatus, type LiveStatus } from '../live-status.ts';
import { manualBlockersFor } from '../manual-blockers.ts';
import { readState, type LaunchState } from '../launch-history.ts';
import type { LaunchConfig } from '../launch-settings.ts';
import type { PlayTrackStatus } from '../google-play.ts';
import { type CliUi, printAgentReport } from './ui.ts';

export interface StatusCommandOptions {
  ui: CliUi;
  out?: (message: string) => void;
  json?: boolean;
  live?: boolean;
  readiness?: boolean;
  config?: LaunchConfig;
  configPath?: string | undefined;
  stateReader?: (projectPath: string) => Promise<LaunchState>;
  liveReader?: (config: LaunchConfig) => Promise<LiveStatus>;
}

type StatusMode = 'readiness' | 'live' | 'local';

export async function runStatusCommand(options: StatusCommandOptions): Promise<void> {
  const config = options.config ?? (await loadConfig(options.configPath));
  const stateReader = options.stateReader ?? readState;
  const state = await stateReader(config.projectPath);
  const blockers = manualBlockersFor(config);
  const live = await loadRequestedLiveStatus(options, config);

  const isAgentReportRequested = options.json == true;

  if (isAgentReportRequested) {
    const out = options.out ?? console.log;

    printAgentReport(out, 'status', {
      mode: pickStatusMode(options),
      local: state.lastShip ?? null,
      live,
      manualBlockers: blockers,
    });

    return;
  }

  options.ui.intro('launch status');

  const isReadinessRequested = options.readiness == true;

  if (isReadinessRequested) {
    blockers.forEach(function printBlocker(blocker) {
      options.ui.warn(`${blocker.code}: ${blocker.label} — ${blocker.detail}`);
    });

    const hasNoBlockers = blockers.length == 0;

    if (hasNoBlockers) {
      options.ui.outro('No manual blockers found.');

      return;
    }

    options.ui.outro(`${String(blockers.length)} manual step(s) remain.`);

    return;
  }

  printLocalState(options.ui, state);

  const hasLiveStatus = live != null;

  if (hasLiveStatus) {
    printLiveState(options.ui, live);
  }

  options.ui.outro('Done.');
}

async function loadRequestedLiveStatus(
  options: StatusCommandOptions,
  config: LaunchConfig,
): Promise<LiveStatus | null> {
  const isLiveRequested = options.live == true;

  if (!isLiveRequested) {
    return null;
  }

  const liveReader = options.liveReader ?? readLiveStatus;

  return liveReader(config);
}

function pickStatusMode(options: StatusCommandOptions): StatusMode {
  const isReadinessRequested = options.readiness == true;

  if (isReadinessRequested) {
    return 'readiness';
  }

  const isLiveRequested = options.live == true;

  if (isLiveRequested) {
    return 'live';
  }

  return 'local';
}

function printLocalState(ui: CliUi, state: LaunchState): void {
  const lastShip = state.lastShip;
  const hasLastShip = lastShip != null;

  if (!hasLastShip) {
    ui.warn('No ships recorded yet.');

    return;
  }

  ui.info(`Last ship: ${lastShip.at}`);
  lastShip.results.forEach(function printShipReport(result) {
    let shipStage = 'uploaded';
    const isSubmitted = result.submitted;

    if (isSubmitted) {
      shipStage = 'submitted';
    }

    ui.info(`${result.platform}: ${result.artifact} — ${shipStage}`);
    result.details.forEach(function printDetail(detail) {
      ui.info(`  - ${detail}`);
    });
  });
}

function printLiveState(ui: CliUi, live: LiveStatus): void {
  const iosStatus = live.ios;
  const hasIosStatus = iosStatus != null;

  if (hasIosStatus) {
    ui.info(
      `iOS ${iosStatus.version ?? 'unknown'}: ${iosStatus.appStoreState ?? 'unknown'}` +
        ` · build ${iosStatus.buildNumber ?? 'none'} (${iosStatus.buildProcessingState ?? 'unknown'})`,
    );
  }

  const androidStatus = live.android;
  const hasAndroidStatus = androidStatus != null;

  if (hasAndroidStatus) {
    ui.info(`Android ${androidStatus.track}: ${describePlayReleases(androidStatus)}`);
  }
}

export function describePlayReleases(playTrack: PlayTrackStatus): string {
  const hasNoReleases = playTrack.releases.length == 0;

  if (hasNoReleases) {
    return 'no active releases';
  }

  return playTrack.releases
    .map(function describeRelease(release) {
      return `${release.status} ${release.versionCodes.join(', ')}`;
    })
    .join(' · ');
}
