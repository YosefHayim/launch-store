import { loadLaunchSettings } from '../launch-settings.ts';
import { getLiveStatus, type LiveStatus } from '../live-status.ts';
import {
  changeRollout,
  type RolloutChange,
  type RolloutChangeAction,
  type RolloutDependencies,
} from '../rollout.ts';
import type { LaunchSettings, Platform } from '../launch-settings.ts';
import { describePlayReleases } from './status.ts';
import { type CliUi, printAgentReport } from './ui.ts';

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

  const isConfirmationSkipped = request.yes;

  if (!isConfirmationSkipped) {
    const isApproved = await request.ui.confirm(
      `Change the ${platform} rollout (${rolloutAction})?`,
    );

    if (!isApproved) {
      throw new Error('Cancelled.');
    }
  }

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
