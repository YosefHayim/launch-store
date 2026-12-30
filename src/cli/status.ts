import { parseArgs } from 'node:util';

import { loadLaunchSettings } from '#src/settings/launch-settings';
import { getLiveStatus, type LiveStatus } from '#src/release/live-status';
import { runDoctor, type DoctorCheck } from '#src/preflight/doctor';
import { listManualBlockers } from '#src/preflight/manual-blockers';
import { loadLaunchHistory, type LaunchHistory } from '#src/release/launch-history';
import type { LaunchSettings } from '#src/settings/launch-settings';
import type { PlayTrackStatus } from '#src/google-play/client';
import { usageError } from '#src/cli/command-arguments';
import { type CommandReport, runReportedCommand } from '#src/cli/command-report';
import { type CliUi, printManualSteps } from '#src/cli/ui';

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

export function runStatusCommand(statusCommand: StatusCommandRequest): Promise<void> {
  return runReportedCommand('status', statusCommand, showStatus);
}

async function showStatus(statusCommand: StatusCommandRequest): Promise<CommandReport> {
  const settings = statusCommand.settings ?? (await loadLaunchSettings(statusCommand.settingsPath));
  const historyReader = statusCommand.historyReader ?? loadLaunchHistory;
  const history = await historyReader(settings.projectPath);

  statusCommand.ui.intro('launch status');

  const checks = await loadReadinessChecks(statusCommand, settings);
  const manualBlockers = listManualBlockers(settings, checks);
  const live = await loadRequestedLiveStatus(statusCommand, settings);
  let closingLine = 'Done.';

  if (statusCommand.readiness == true) {
    printManualSteps(statusCommand.ui, manualBlockers);
    closingLine = describeRemainingSteps(manualBlockers.length);
  } else {
    printLastUpload(statusCommand.ui, history);
  }

  if (live != null) {
    printLiveStatus(statusCommand.ui, live);
  }

  return {
    agentFields: {
      mode: pickStatusMode(statusCommand),
      local: history.lastUpload ?? null,
      live,
      manualBlockers,
    },
    noteTitle: null,
    noteLines: [],
    closingLine,
  };
}

function describeRemainingSteps(manualStepCount: number): string {
  if (manualStepCount == 0) {
    return 'No manual steps left.';
  }

  return `${String(manualStepCount)} manual step(s) remain.`;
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
