import { loadConfig } from '../launch-settings.ts';
import { readLiveStatus, type LiveStatus } from '../live-status.ts';
import {
  changeRollout,
  type RolloutChange,
  type RolloutChangeAction,
  type RolloutDependencies,
} from '../rollout.ts';
import type { LaunchConfig, Platform } from '../launch-settings.ts';
import { writeJsonEnvelope } from '../unknown-fields.ts';
import type { CliUi } from './ui.ts';

export type RolloutAction = 'status' | RolloutChangeAction;

export interface RolloutCommandOptions {
  ui: CliUi;
  out?: (message: string) => void;
  action: RolloutAction;
  platform?: Platform;
  versionCode?: string;
  yes: boolean;
  json?: boolean;
  config?: LaunchConfig;
  configPath?: string;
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

  if (options.action == 'status') {
    const status = await (options.statusReader ?? readLiveStatus)(config);

    if (options.json == true) {
      writeJsonEnvelope(out, 'rollout', {
        action: 'status',
        ios: status.ios,
        android: status.android,
      });

      return;
    }

    options.ui.intro('launch rollout status');

    if (status.ios != null) {
      options.ui.info(
        `ios ${status.ios.version ?? 'unknown'}: ${status.ios.phasedReleaseState ?? 'no phased release'}`,
      );
    }

    if (status.android != null) {
      const releases = status.android.releases.map(function describe(release) {
        return `${release.status} ${release.versionCodes.join(', ')}`;
      });

      options.ui.info(`android ${status.android.track}: ${releases.join(' · ') || 'no releases'}`);
    }

    options.ui.outro('Done.');

    return;
  }

  const platform = options.platform;

  if (platform == null) {
    throw new Error('--platform is required for rollout changes.');
  }

  if (!options.yes) {
    const approved = await options.ui.confirm(
      `Change the ${platform} rollout (${options.action})?`,
    );

    if (!approved) {
      throw new Error('Cancelled.');
    }
  }

  const change = await (options.changer ?? changeRollout)(config, options.action, platform, {
    ...(options.versionCode == null ? {} : { versionCode: options.versionCode }),
  });

  if (options.json == true) {
    writeJsonEnvelope(out, 'rollout', { action: options.action, result: change });

    return;
  }

  options.ui.intro(`launch rollout ${options.action}`);
  options.ui.info(`${change.platform}: ${change.detail}`);
  change.manualBlockers.forEach(function printBlocker(blocker) {
    options.ui.warn(`${blocker.code}: ${blocker.label} — ${blocker.detail} (${blocker.source})`);
  });
  options.ui.outro(change.changed ? 'Rollout updated.' : 'No store changes were needed.');
}
