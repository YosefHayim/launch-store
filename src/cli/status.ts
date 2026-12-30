import { parseArgs } from 'node:util';

import { loadLaunchSettings } from '#src/settings/launch-settings';
import { getLiveStatus, type LiveStatus } from '#src/release/live-status';
import { runDoctor, type DoctorCheck } from '#src/preflight/doctor';
import { listManualBlockers } from '#src/preflight/manual-blockers';
import { loadLaunchHistory, type LaunchHistory } from '#src/release/launch-history';
import type { LaunchSettings } from '#src/settings/launch-settings';
import type { PlayTrackStatus } from '#src/google-play/client';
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
  checks?: (settings: LaunchSettings) => Promise<DoctorCheck[]>;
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

export async function runStatusCommand(statusCommand: StatusCommandRequest): Promise<void> {
  const settings = statusCommand.settings ?? (await loadLaunchSettings(statusCommand.settingsPath));
  const historyReader = statusCommand.historyReader ?? loadLaunchHistory;
  const history = await historyReader(settings.projectPath);
  const isAgentReportRequested = statusCommand.isAgentReportRequested == true;

  if (!isAgentReportRequested) {
    statusCommand.ui.intro('launch status');
  }

  const checks = await loadReadinessChecks(statusCommand, settings);
  const blockers = listManualBlockers(settings, checks);
  const live = await loadRequestedLiveStatus(statusCommand, settings);

  if (isAgentReportRequested) {
    const out = statusCommand.out ?? console.log;

    printAgentReport(out, 'status', {
      mode: pickStatusMode(statusCommand),
      local: history.lastUpload ?? null,
      live,
      manualBlockers: blockers,
    });

    return;
  }

  if (statusCommand.readiness == true) {
    blockers.forEach(function printBlocker(blocker) {
      statusCommand.ui.warn(`${blocker.code}: ${blocker.label} — ${blocker.detail}`);
    });

    if (blockers.length == 0) {
      statusCommand.ui.outro('No manual blockers found.');

      return;
    }

    statusCommand.ui.outro(`${String(blockers.length)} manual step(s) remain.`);

    return;
  }

  printLastUpload(statusCommand.ui, history);

  if (live != null) {
    printLiveStatus(statusCommand.ui, live);
  }

  statusCommand.ui.outro('Done.');
}

/** The doctor checks that show which manual steps are done. Only --readiness asks the stores. */
async function loadReadinessChecks(
  statusCommand: StatusCommandRequest,
  settings: LaunchSettings,
): Promise<DoctorCheck[]> {
  if (statusCommand.readiness != true) {
    return [];
  }

  const runChecks = statusCommand.checks ?? runDoctor;

  if (statusCommand.isAgentReportRequested == true) {
    return runChecks(settings);
  }

  return statusCommand.ui.waitFor('Checking what is already done', function checkSetup() {
    return runChecks(settings);
  });
}

async function loadRequestedLiveStatus(
  statusCommand: StatusCommandRequest,
  settings: LaunchSettings,
): Promise<LiveStatus | null> {
  if (statusCommand.live != true) {
    return null;
  }

  const liveReader = statusCommand.liveReader ?? getLiveStatus;

  return liveReader(settings);
}

function pickStatusMode(statusCommand: StatusCommandRequest): StatusMode {
  if (statusCommand.readiness == true) {
    return 'readiness';
  }

  if (statusCommand.live == true) {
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
