// Rollout control: hold, resume, or schedule the current release on one store.

import { AppleClient, readAttribute, type AppleReleaseClient } from './apple/client.ts';
import {
  createPlayClient,
  setPlayRollout,
  type PlayEditClient,
  type PlayTrackStatus,
} from './google-play.ts';
import { readAppleCredentials, readGoogleCredentials } from './keychain.ts';
import { PLAY_ROLLOUT_SCHEDULE, type ManualBlocker } from './manual-blockers.ts';
import type { AndroidConfig, IosConfig, LaunchConfig, Platform } from './launch-settings.ts';

export type RolloutChangeAction = 'hold' | 'resume' | 'schedule';

export interface RolloutChange {
  platform: Platform;
  action: RolloutChangeAction;
  changed: boolean;
  detail: string;
  manualBlockers: ManualBlocker[];
}

export interface RolloutDependencies {
  appleCredentials?: Awaited<ReturnType<typeof readAppleCredentials>>;
  appleClient?: AppleReleaseClient;
  googleServiceAccount?: (packageName: string) => Promise<string>;
  playClient?: (serviceAccountJson: string) => PlayEditClient;
  versionCode?: string;
}

export async function changeRollout(
  config: LaunchConfig,
  action: RolloutChangeAction,
  platform: Platform,
  dependencies: RolloutDependencies = {},
): Promise<RolloutChange> {
  if (platform == 'ios') {
    return changeIosRollout(requireIosConfig(config), action, dependencies);
  }

  return changeAndroidRollout(requireAndroidConfig(config), action, dependencies);
}

async function changeIosRollout(
  app: IosConfig,
  action: RolloutChangeAction,
  dependencies: RolloutDependencies,
): Promise<RolloutChange> {
  const client = dependencies.appleClient ?? (await readAppleClient(dependencies));
  const storeApp = await client.findApp(app.bundleId);
  const version = await client.findEditableVersion(storeApp.id, app.version);

  if (version == null || readAttribute(version, 'versionString') != app.version) {
    throw new Error(`No App Store Connect version ${app.version} for ${app.bundleId}.`);
  }

  const existing = await client.readPhasedRelease(version.id);

  if (action == 'schedule') {
    if (existing != null) {
      return rolloutChange(
        'ios',
        action,
        false,
        `Phased release already scheduled (${existing.state ?? 'unknown'}).`,
      );
    }

    const created = await client.startPhasedRelease(version.id);

    return rolloutChange(
      'ios',
      action,
      true,
      `Phased release scheduled (${created.state ?? 'INACTIVE'}).`,
    );
  }

  if (existing == null) {
    throw new Error(
      'No phased release for this version. Run rollout schedule --platform ios first.',
    );
  }

  const desired = action == 'hold' ? 'PAUSED' : 'ACTIVE';

  if (existing.state == desired) {
    return rolloutChange('ios', action, false, `Phased release already ${desired}.`);
  }

  const updated = await client.setPhasedReleaseState(existing.id, desired);

  return rolloutChange('ios', action, true, `Phased release ${updated.state ?? desired}.`);
}

async function changeAndroidRollout(
  app: AndroidConfig,
  action: RolloutChangeAction,
  dependencies: RolloutDependencies,
): Promise<RolloutChange> {
  if (action == 'schedule') {
    return {
      platform: 'android',
      action,
      changed: false,
      detail: PLAY_ROLLOUT_SCHEDULE.detail,
      manualBlockers: [PLAY_ROLLOUT_SCHEDULE],
    };
  }

  const serviceAccount =
    dependencies.googleServiceAccount == null
      ? await readGoogleCredentials(app.packageName)
      : await dependencies.googleServiceAccount(app.packageName);
  const clientFactory = dependencies.playClient ?? createPlayClient;
  const updated: PlayTrackStatus = await setPlayRollout(clientFactory(serviceAccount), {
    packageName: app.packageName,
    track: app.track,
    status: action == 'hold' ? 'halted' : 'resume',
    ...(dependencies.versionCode == null ? {} : { versionCode: dependencies.versionCode }),
  });
  const serving = updated.releases.find(function isServing(release) {
    return (
      release.status == 'halted' || release.status == 'inProgress' || release.status == 'completed'
    );
  });

  return rolloutChange(
    'android',
    action,
    true,
    `Track ${updated.track}: ${serving?.status ?? 'updated'} ${serving?.versionCodes.join(', ') ?? ''}`.trim(),
  );
}

async function readAppleClient(dependencies: RolloutDependencies): Promise<AppleReleaseClient> {
  const credentials = dependencies.appleCredentials ?? (await readAppleCredentials());

  return new AppleClient(credentials);
}

function rolloutChange(
  platform: Platform,
  action: RolloutChangeAction,
  changed: boolean,
  detail: string,
): RolloutChange {
  return { platform, action, changed, detail, manualBlockers: [] };
}

function requireIosConfig(config: LaunchConfig): IosConfig {
  if (config.ios == null) {
    throw new Error('launch.config.ts has no ios block.');
  }

  return config.ios;
}

function requireAndroidConfig(config: LaunchConfig): AndroidConfig {
  if (config.android == null) {
    throw new Error('launch.config.ts has no android block.');
  }

  return config.android;
}
