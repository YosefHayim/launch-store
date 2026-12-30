import { parseArgs } from 'node:util';

import { confirmChange } from '#src/confirm-change';
import { loadLaunchSettings } from '#src/settings/launch-settings';
import { getLiveStatus, type LiveStatus } from '#src/release/live-status';
import {
  changeRollout,
  type RolloutChangeAction,
  type RolloutDependencies,
} from '#src/release/rollout';
import type { LaunchSettings, Platform } from '#src/settings/launch-settings';
import {
  parsePlatformFlag,
  parseVersionCodeFlag,
  rejectExtraWords,
  requirePlatformFlag,
  usageError,
} from '#src/cli/command-arguments';
import { type CommandReport, runReportedCommand } from '#src/cli/command-report';
import { describePlayReleases } from '#src/google-play/tracks';
import { type CliUi, printManualSteps } from '#src/cli/ui';

export type RolloutAction = 'status' | RolloutChangeAction;

export interface RolloutCommandRequest {
  ui: CliUi;
  out?: (message: string) => void;
  action: RolloutAction;
  platform?: Platform | undefined;
  versionCode?: string | undefined;
  yes: boolean;
  isAgentReportRequested?: boolean;
  settings?: LaunchSettings;
  settingsPath?: string | undefined;
  statusReader?: (settings: LaunchSettings) => Promise<LiveStatus>;
  dependencies?: RolloutDependencies;
}

export function parseRolloutArguments(commandArguments: string[]) {
  const { values: flags, positionals: words } = parseArgs({
    args: commandArguments,
    allowPositionals: true,
    options: {
      config: { type: 'string' },
      platform: { type: 'string' },
      'version-code': { type: 'string' },
      yes: { type: 'boolean', short: 'y', default: false },
      json: { type: 'boolean', default: false },
    },
  });
  const action = parseRolloutAction(words[0]);
  let platform = parsePlatformFlag(flags.platform);

  rejectExtraWords(words, 1);

  if (action != 'status') {
    platform = requirePlatformFlag(flags.platform);
  }

  const versionCode = parseVersionCodeFlag(flags['version-code']);

  if (versionCode != null && platform == 'ios') {
    throw usageError('--version-code is for Android; an iOS rollout has none.');
  }

  return {
    action,
    platform,
    versionCode,
    settingsPath: flags.config,
    yes: flags.yes,
    isAgentReportRequested: flags.json,
  };
}

function parseRolloutAction(action: string | undefined): RolloutAction {
  switch (action) {
    case 'status':
    case 'hold':
    case 'resume':
    case 'complete':
    case 'schedule':
      return action;
    default:
      throw usageError('rollout needs status, hold, resume, complete, or schedule.');
  }
}

export function runRolloutCommand(rolloutCommand: RolloutCommandRequest): Promise<void> {
  return runReportedCommand('rollout', rolloutCommand, showOrChangeRollout);
}

async function showOrChangeRollout(rolloutCommand: RolloutCommandRequest): Promise<CommandReport> {
  const settings =
    rolloutCommand.settings ?? (await loadLaunchSettings(rolloutCommand.settingsPath));
  const rolloutAction = rolloutCommand.action;

  if (rolloutAction == 'status') {
    const statusReader = rolloutCommand.statusReader ?? getLiveStatus;
    const status = await statusReader(settings);

    printRolloutStatus(rolloutCommand.ui, status);

    return {
      agentFields: { action: 'status', ios: status.ios, android: status.android },
      noteTitle: null,
      noteLines: [],
      closingLine: 'Done.',
    };
  }

  const platform = requirePlatformFlag(rolloutCommand.platform);

  await confirmChange(
    { yes: rolloutCommand.yes, confirmation: rolloutCommand.ui },
    `Change the ${platform} rollout (${rolloutAction})?`,
  );

  const rolloutDependencies: RolloutDependencies = { ...rolloutCommand.dependencies };
  const versionCode = rolloutCommand.versionCode;

  if (versionCode != null) {
    rolloutDependencies.versionCode = versionCode;
  }

  const change = await changeRollout({
    settings,
    action: rolloutAction,
    platform,
    dependencies: rolloutDependencies,
  });

  rolloutCommand.ui.intro(`launch rollout ${rolloutAction}`);
  rolloutCommand.ui.step(`${change.platform}: ${change.detail}`);
  printManualSteps(rolloutCommand.ui, change.manualBlockers);

  let closingLine = 'No store changes were needed.';

  if (change.changed) {
    closingLine = 'Rollout updated.';
  }

  return {
    agentFields: { action: rolloutAction, result: change },
    noteTitle: null,
    noteLines: [],
    closingLine,
  };
}

function printRolloutStatus(ui: CliUi, status: LiveStatus): void {
  ui.intro('launch rollout status');

  const iosStatus = status.ios;

  if (iosStatus != null) {
    ui.step(
      `ios ${iosStatus.version ?? 'unknown'}: ${iosStatus.phasedReleaseState ?? 'no phased release'}`,
    );
  }

  const playTrack = status.android;

  if (playTrack != null) {
    ui.step(`android ${playTrack.track}: ${describePlayReleases(playTrack)}`);
  }
}
