import { parseArgs } from 'node:util';

import { confirmChange } from '#src/confirm-change';
import { loadLaunchSettings } from '#src/settings/launch-settings';
import { getLiveStatus, type LiveStatus } from '#src/release/live-status';
import {
  changeRollout,
  type RolloutChange,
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
  changer?: (
    settings: LaunchSettings,
    action: RolloutChangeAction,
    platform: Platform,
    dependencies?: RolloutDependencies,
  ) => Promise<RolloutChange>;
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

  return {
    action,
    platform,
    versionCode: parseVersionCodeFlag(flags['version-code']),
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

export async function runRolloutCommand(request: RolloutCommandRequest): Promise<void> {
  const settings = request.settings ?? (await loadLaunchSettings(request.settingsPath));
  const out = request.out ?? console.log;
  const rolloutAction = request.action;
  const isAgentReportRequested = request.isAgentReportRequested == true;
  const isStatusAction = rolloutAction == 'status';

  if (isStatusAction) {
    const statusReader = request.statusReader ?? getLiveStatus;
    const status = await statusReader(settings);

    if (isAgentReportRequested) {
      printAgentReport(out, 'rollout', {
        action: 'status',
        ios: status.ios,
        android: status.android,
      });

      return;
    }

    printRolloutStatus(request.ui, status);

    return;
  }

  const platform = request.platform;
  const hasNoPlatform = platform == null;

  if (hasNoPlatform) {
    throw new Error('--platform is required for rollout changes.');
  }

  await confirmChange(
    { yes: request.yes, confirmation: request.ui },
    `Change the ${platform} rollout (${rolloutAction})?`,
  );

  const rolloutDependencies: RolloutDependencies = {};
  const versionCode = request.versionCode;
  const hasVersionCode = versionCode != null;

  if (hasVersionCode) {
    rolloutDependencies.versionCode = versionCode;
  }

  const changer = request.changer ?? changeRollout;
  const change = await changer(settings, rolloutAction, platform, rolloutDependencies);

  if (isAgentReportRequested) {
    printAgentReport(out, 'rollout', { action: rolloutAction, result: change });

    return;
  }

  request.ui.intro(`launch rollout ${rolloutAction}`);
  request.ui.step(`${change.platform}: ${change.detail}`);
  change.manualBlockers.forEach(function printBlocker(blocker) {
    request.ui.warn(`${blocker.code}: ${blocker.label} — ${blocker.detail} (${blocker.source})`);
  });

  const hasStoreChange = change.changed;

  if (hasStoreChange) {
    request.ui.outro('Rollout updated.');

    return;
  }

  request.ui.outro('No store changes were needed.');
}

function printRolloutStatus(ui: CliUi, status: LiveStatus): void {
  ui.intro('launch rollout status');

  const iosStatus = status.ios;
  const hasIosStatus = iosStatus != null;

  if (hasIosStatus) {
    ui.step(
      `ios ${iosStatus.version ?? 'unknown'}: ${iosStatus.phasedReleaseState ?? 'no phased release'}`,
    );
  }

  const playTrack = status.android;
  const hasPlayTrack = playTrack != null;

  if (hasPlayTrack) {
    ui.step(`android ${playTrack.track}: ${describePlayReleases(playTrack)}`);
  }

  ui.outro('Done.');
}
