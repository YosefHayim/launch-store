import { loadConfig } from '../launch-settings.ts';
import { readLiveStatus, type LiveStatus } from '../live-status.ts';
import {
  changeRollout,
  type RolloutChange,
  type RolloutChangeAction,
  type RolloutDependencies,
} from '../rollout.ts';
import type { LaunchConfig, Platform } from '../launch-settings.ts';
import { describePlayReleases } from './status.ts';
import { type CliUi, printAgentReport } from './ui.ts';

export type RolloutAction = 'status' | RolloutChangeAction;

export interface RolloutCommandOptions {
  ui: CliUi;
  out?: (message: string) => void;
  action: RolloutAction;
  platform?: Platform | undefined;
  versionCode?: string | undefined;
  yes: boolean;
  json?: boolean;
  config?: LaunchConfig;
  configPath?: string | undefined;
  statusReader?: (config: LaunchConfig) => Promise<LiveStatus>;
  changer?: (
    config: LaunchConfig,
    action: RolloutChangeAction,
    platform: Platform,
    dependencies?: RolloutDependencies,
  ) => Promise<RolloutChange>;
}

export async function runRolloutCommand(options: RolloutCommandOptions): Promise<void> {
  const config = options.config ?? (await loadConfig(options.configPath));
  const out = options.out ?? console.log;
  const rolloutAction = options.action;
  const isAgentReportRequested = options.json == true;
  const isStatusAction = rolloutAction == 'status';

  if (isStatusAction) {
    const statusReader = options.statusReader ?? readLiveStatus;
    const status = await statusReader(config);

    if (isAgentReportRequested) {
      printAgentReport(out, 'rollout', {
        action: 'status',
        ios: status.ios,
        android: status.android,
      });

      return;
    }

    printRolloutStatus(options.ui, status);

    return;
  }

  const platform = options.platform;
  const hasNoPlatform = platform == null;

  if (hasNoPlatform) {
    throw new Error('--platform is required for rollout changes.');
  }

  const isConfirmationSkipped = options.yes;

  if (!isConfirmationSkipped) {
    const isApproved = await options.ui.confirm(
      `Change the ${platform} rollout (${rolloutAction})?`,
    );

    if (!isApproved) {
      throw new Error('Cancelled.');
    }
  }

  const rolloutDependencies: RolloutDependencies = {};
  const versionCode = options.versionCode;
  const hasVersionCode = versionCode != null;

  if (hasVersionCode) {
    rolloutDependencies.versionCode = versionCode;
  }

  const changer = options.changer ?? changeRollout;
  const change = await changer(config, rolloutAction, platform, rolloutDependencies);

  if (isAgentReportRequested) {
    printAgentReport(out, 'rollout', { action: rolloutAction, result: change });

    return;
  }

  options.ui.intro(`launch rollout ${rolloutAction}`);
  options.ui.info(`${change.platform}: ${change.detail}`);
  change.manualBlockers.forEach(function printBlocker(blocker) {
    options.ui.warn(`${blocker.code}: ${blocker.label} — ${blocker.detail} (${blocker.source})`);
  });

  const hasStoreChange = change.changed;

  if (hasStoreChange) {
    options.ui.outro('Rollout updated.');

    return;
  }

  options.ui.outro('No store changes were needed.');
}

function printRolloutStatus(ui: CliUi, status: LiveStatus): void {
  ui.intro('launch rollout status');

  const iosStatus = status.ios;
  const hasIosStatus = iosStatus != null;

  if (hasIosStatus) {
    ui.info(
      `ios ${iosStatus.version ?? 'unknown'}: ${iosStatus.phasedReleaseState ?? 'no phased release'}`,
    );
  }

  const playTrack = status.android;
  const hasPlayTrack = playTrack != null;

  if (hasPlayTrack) {
    ui.info(`android ${playTrack.track}: ${describePlayReleases(playTrack)}`);
  }

  ui.outro('Done.');
}
