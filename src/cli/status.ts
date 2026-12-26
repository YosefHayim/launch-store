import { parseArgs } from 'node:util';

import { loadLaunchSettings } from '#src/settings/launch-settings';
import { getLiveStatus, type LiveStatus } from '#src/release/live-status';
import { listManualBlockers } from '#src/preflight/manual-blockers';
import { loadLaunchHistory, type LaunchHistory } from '#src/release/launch-history';
import type { LaunchSettings } from '#src/settings/launch-settings';
import type { PlayTrackStatus } from '#src/google-play/play-releases';
import { usageError } from '#src/cli/command-arguments';
import { type CliUi, printAgentReport } from '#src/cli/ui';

export interface StatusCommandRequest {
  ui: CliUi;
  out?: (message: string) => void;
  isAgentReportRequested?: boolean;
  live?: boolean;
  readiness?: boolean;
  settings?: LaunchSettings;
  settingsPath?: string | undefined;
  historyReader?: (projectPath: string) => Promise<LaunchHistory>;
  liveReader?: (settings: LaunchSettings) => Promise<LiveStatus>;
}

type StatusMode = 'readiness' | 'live' | 'local';

export function parseStatusArguments(commandArguments: string[]) {
  const { values: flags } = parseArgs({
    args: commandArguments,
    options: {
      config: { type: 'string' },
      live: { type: 'boolean', default: false },
      readiness: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
    },
  });

  if (flags.live && flags.readiness) {
    throw usageError('Use --live or --readiness, not both.');
  }

  return {
    settingsPath: flags.config,
    live: flags.live,
    readiness: flags.readiness,
    isAgentReportRequested: flags.json,
  };
}

export async function runStatusCommand(request: StatusCommandRequest): Promise<void> {
  const settings = request.settings ?? (await loadLaunchSettings(request.settingsPath));
  const historyReader = request.historyReader ?? loadLaunchHistory;
  const history = await historyReader(settings.projectPath);
  const blockers = listManualBlockers(settings);
  const live = await loadRequestedLiveStatus(request, settings);

  const isAgentReportRequested = request.isAgentReportRequested == true;

  if (isAgentReportRequested) {
    const out = request.out ?? console.log;

    printAgentReport(out, 'status', {
      mode: pickStatusMode(request),
      local: history.lastUpload ?? null,
      live,
      manualBlockers: blockers,
    });

    return;
  }

  request.ui.intro('launch status');

  if (request.readiness == true) {
    blockers.forEach(function printBlocker(blocker) {
      request.ui.warn(`${blocker.code}: ${blocker.label} — ${blocker.detail}`);
    });

    if (blockers.length == 0) {
      request.ui.outro('No manual blockers found.');

      return;
    }

    request.ui.outro(`${String(blockers.length)} manual step(s) remain.`);

    return;
  }

  printLastUpload(request.ui, history);

  if (live != null) {
    printLiveStatus(request.ui, live);
  }

  request.ui.outro('Done.');
}

async function loadRequestedLiveStatus(
  request: StatusCommandRequest,
  settings: LaunchSettings,
): Promise<LiveStatus | null> {
  if (request.live != true) {
    return null;
  }

  const liveReader = request.liveReader ?? getLiveStatus;

  return liveReader(settings);
}

function pickStatusMode(request: StatusCommandRequest): StatusMode {
  if (request.readiness == true) {
    return 'readiness';
  }

  if (request.live == true) {
    return 'live';
  }

  return 'local';
}

function printLastUpload(ui: CliUi, history: LaunchHistory): void {
  const lastUpload = history.lastUpload;

  if (lastUpload == null) {
    ui.warn('No uploads recorded yet.');

    return;
  }

  ui.step(`Last upload: ${lastUpload.at}`);
  lastUpload.results.forEach(function printUploadReport(uploadReport) {
    let uploadStage = 'uploaded';

    if (uploadReport.submitted) {
      uploadStage = 'submitted';
    }

    ui.step(`${uploadReport.platform}: ${uploadReport.artifact} — ${uploadStage}`);
    uploadReport.details.forEach(function printDetail(detail) {
      ui.step(`  - ${detail}`);
    });
  });
}

function printLiveStatus(ui: CliUi, live: LiveStatus): void {
  const iosStatus = live.ios;

  if (iosStatus != null) {
    ui.step(
      `iOS ${iosStatus.version ?? 'unknown'}: ${iosStatus.appStoreState ?? 'unknown'}` +
        ` · build ${iosStatus.buildNumber ?? 'none'} (${iosStatus.buildProcessingState ?? 'unknown'})`,
    );
  }

  const androidTracks = live.androidTracks;

  if (androidTracks != null) {
    androidTracks.forEach(function printPlayTrack(playTrack) {
      ui.step(`Android ${playTrack.track}: ${describePlayReleases(playTrack)}`);
    });
  }
}

export function describePlayReleases(playTrack: PlayTrackStatus): string {
  if (playTrack.releases.length == 0) {
    return 'no active releases';
  }

  return playTrack.releases
    .map(function describeRelease(release) {
      return `${release.status} ${release.versionCodes.join(', ')}`;
    })
    .join(' · ');
}
