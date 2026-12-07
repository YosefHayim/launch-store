// Rollout control: hold, resume, or schedule the current release on one store.

import {
  createAppleClient,
  readAttribute,
  type AppleCredentials,
  type ApplePhasedRelease,
  type AppleReleaseClient,
} from './apple/client.ts';
import {
  createPlayClient,
  setPlayRollout,
  type PlayEditClient,
  type PlayRelease,
  type PlayRolloutInput,
  type PlayRolloutStatus,
} from './google-play.ts';
import { readGoogleCredentials } from './keychain.ts';
import { PLAY_ROLLOUT_SCHEDULE, type ManualBlocker } from './manual-blockers.ts';
import { requireAndroidApp, requireIosApp } from './launch-settings.ts';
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
  appleCredentials?: AppleCredentials;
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
  switch (platform) {
    case 'ios':
      return changeIosRollout(requireIosApp(config), action, dependencies);
    case 'android':
      return changeAndroidRollout(requireAndroidApp(config), action, dependencies);
  }
}

async function changeIosRollout(
  app: IosConfig,
  action: RolloutChangeAction,
  dependencies: RolloutDependencies,
): Promise<RolloutChange> {
  const client =
    dependencies.appleClient ?? (await createAppleClient(dependencies.appleCredentials));
  const storeApp = await client.findApp(app.bundleId);
  const version = await client.findEditableVersion(storeApp.id, app.version);
  const hasNoConfiguredVersion =
    version == null || readAttribute(version, 'versionString') != app.version;

  if (hasNoConfiguredVersion) {
    throw new Error(`No App Store Connect version ${app.version} for ${app.bundleId}.`);
  }

  const phasedRelease = await client.readPhasedRelease(version.id);
  const isScheduleAction = action == 'schedule';

  if (isScheduleAction) {
    return scheduleIosPhasedRelease(client, version.id, phasedRelease);
  }

  const hasNoPhasedRelease = phasedRelease == null;

  if (hasNoPhasedRelease) {
    throw new Error(
      'No phased release for this version. Run rollout schedule --platform ios first.',
    );
  }

  const targetState = pickPhasedReleaseTarget(action);
  const isAlreadyAtTarget = phasedRelease.state == targetState;

  if (isAlreadyAtTarget) {
    return rolloutChange('ios', action, false, `Phased release already ${targetState}.`);
  }

  const updated = await client.setPhasedReleaseState(phasedRelease.id, targetState);

  return rolloutChange('ios', action, true, `Phased release ${updated.state ?? targetState}.`);
}

async function scheduleIosPhasedRelease(
  client: AppleReleaseClient,
  versionId: string,
  phasedRelease: ApplePhasedRelease | null,
): Promise<RolloutChange> {
  const hasPhasedRelease = phasedRelease != null;

  if (hasPhasedRelease) {
    return rolloutChange(
      'ios',
      'schedule',
      false,
      `Phased release already scheduled (${phasedRelease.state ?? 'unknown'}).`,
    );
  }

  const created = await client.startPhasedRelease(versionId);

  return rolloutChange(
    'ios',
    'schedule',
    true,
    `Phased release scheduled (${created.state ?? 'INACTIVE'}).`,
  );
}

function pickPhasedReleaseTarget(action: 'hold' | 'resume'): 'PAUSED' | 'ACTIVE' {
  switch (action) {
    case 'hold':
      return 'PAUSED';
    case 'resume':
      return 'ACTIVE';
  }
}

async function changeAndroidRollout(
  app: AndroidConfig,
  action: RolloutChangeAction,
  dependencies: RolloutDependencies,
): Promise<RolloutChange> {
  const isScheduleAction = action == 'schedule';

  if (isScheduleAction) {
    return {
      platform: 'android',
      action,
      changed: false,
      detail: PLAY_ROLLOUT_SCHEDULE.detail,
      manualBlockers: [PLAY_ROLLOUT_SCHEDULE],
    };
  }

  const loadServiceAccountKey = dependencies.googleServiceAccount ?? readGoogleCredentials;
  const serviceAccountKey = await loadServiceAccountKey(app.packageName);
  const createPlayEditClient = dependencies.playClient ?? createPlayClient;
  const requestedRollout: PlayRolloutInput = {
    packageName: app.packageName,
    track: app.track,
    status: pickPlayRolloutStatus(action),
  };
  const versionCode = dependencies.versionCode;
  const hasVersionCode = versionCode != null;

  if (hasVersionCode) {
    requestedRollout.versionCode = versionCode;
  }

  const updated = await setPlayRollout(createPlayEditClient(serviceAccountKey), requestedRollout);
  const servingRelease = updated.releases.find(function isServing(release) {
    return (
      release.status == 'halted' || release.status == 'inProgress' || release.status == 'completed'
    );
  });

  return rolloutChange(
    'android',
    action,
    true,
    describeServingRelease(updated.track, servingRelease),
  );
}

function pickPlayRolloutStatus(action: 'hold' | 'resume'): PlayRolloutStatus {
  switch (action) {
    case 'hold':
      return 'halted';
    case 'resume':
      return 'resume';
  }
}

function describeServingRelease(track: string, servingRelease: PlayRelease | undefined): string {
  const hasNoServingRelease = servingRelease == null;

  if (hasNoServingRelease) {
    return `Track ${track}: updated`;
  }

  return `Track ${track}: ${servingRelease.status} ${servingRelease.versionCodes.join(', ')}`.trim();
}

function rolloutChange(
  platform: Platform,
  action: RolloutChangeAction,
  changed: boolean,
  detail: string,
): RolloutChange {
  return { platform, action, changed, detail, manualBlockers: [] };
}
