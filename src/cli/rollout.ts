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
  usageError,
} from '#src/cli/command-arguments';
import { describePlayReleases } from '#src/cli/status';
import { type CliUi, printAgentReport } from '#src/cli/ui';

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
  const platform = parsePlatformFlag(flags.platform);

  rejectExtraWords(words, 1);

  if (action != 'status' && platform == null) {
    throw usageError('--platform is required to change a rollout.');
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

export async function runRolloutCommand(rolloutCommand: RolloutCommandRequest): Promise<void> {
  const settings =
    rolloutCommand.settings ?? (await loadLaunchSettings(rolloutCommand.settingsPath));
  const out = rolloutCommand.out ?? console.log;
  const rolloutAction = rolloutCommand.action;
  const isAgentReportRequested = rolloutCommand.isAgentReportRequested == true;

  if (rolloutAction == 'status') {
    const statusReader = rolloutCommand.statusReader ?? getLiveStatus;
    const status = await statusReader(settings);

    if (isAgentReportRequested) {
      printAgentReport(out, 'rollout', {
        action: 'status',
        ios: status.ios,
        android: status.android,
      });

      return;
    }

    printRolloutStatus(rolloutCommand.ui, status);

    return;
  }

  const platform = rolloutCommand.platform;

  if (platform == null) {
    throw new Error('--platform is required for rollout changes.');
  }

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

  if (isAgentReportRequested) {
    printAgentReport(out, 'rollout', { action: rolloutAction, result: change });

    return;
  }

  rolloutCommand.ui.intro(`launch rollout ${rolloutAction}`);
  rolloutCommand.ui.step(`${change.platform}: ${change.detail}`);
  change.manualBlockers.forEach(function printBlocker(blocker) {
    rolloutCommand.ui.warn(
      `${blocker.code}: ${blocker.label} — ${blocker.detail} (${blocker.source})`,
    );
  });

  if (change.changed) {
    rolloutCommand.ui.outro('Rollout updated.');

    return;
  }

  rolloutCommand.ui.outro('No store changes were needed.');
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

  ui.outro('Done.');
}
