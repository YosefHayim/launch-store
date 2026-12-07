// Rollout control: hold, resume, complete, or schedule the current release on one store.

import {
  createAppleClient,
  pickAttribute,
  type AppleCredentials,
  type ApplePhasedRelease,
  type AppleReleaseClient,
  type PhasedReleaseChange,
} from '#src/apple/client';
import {
  createPlayClient,
  setPlayRollout,
  type PlayEditClient,
  type PlayRelease,
  type PlayRolloutRequest,
  type PlayRolloutStatus,
} from '#src/google-play/play-releases';
import { loadGoogleCredentials } from '#src/keychain';
import { PLAY_ROLLOUT_SCHEDULE, type ManualBlocker } from '#src/preflight/manual-blockers';
import { requireAndroidApp, requireIosApp } from '#src/settings/launch-settings';
import type {
  AndroidAppSettings,
  IosAppSettings,
  LaunchSettings,
  Platform,
} from '#src/settings/launch-settings';

export type RolloutChangeAction = 'hold' | 'resume' | 'complete' | 'schedule';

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
  loadServiceAccountKey?: (packageName: string) => Promise<string>;
  createPlayEditClient?: (serviceAccountKey: string) => PlayEditClient;
  versionCode?: string;
}

export async function changeRollout(
  settings: LaunchSettings,
  action: RolloutChangeAction,
  platform: Platform,
  dependencies: RolloutDependencies = {},
): Promise<RolloutChange> {
  switch (platform) {
    case 'ios':
      return changeIosRollout(requireIosApp(settings), action, dependencies);
    case 'android':
      return changeAndroidRollout(requireAndroidApp(settings), action, dependencies);
  }
}

async function changeIosRollout(
  app: IosAppSettings,
  action: RolloutChangeAction,
  dependencies: RolloutDependencies,
): Promise<RolloutChange> {
  const client =
    dependencies.appleClient ?? (await createAppleClient(dependencies.appleCredentials));
  const storeApp = await client.findApp(app.bundleId);
  const version = await client.findEditableVersion(storeApp.id, app.version);
  const hasNoConfiguredVersion =
    version == null || pickAttribute(version, 'versionString') != app.version;

  if (hasNoConfiguredVersion) {
    throw new Error(`No App Store Connect version ${app.version} for ${app.bundleId}.`);
  }

  const phasedRelease = await client.getPhasedRelease(version.id);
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

  const targetStatus = pickPhasedReleaseTarget(action);
  const isAlreadyAtTarget = phasedRelease.state == targetStatus;

  if (isAlreadyAtTarget) {
    return createRolloutChange('ios', action, false, `Phased release already ${targetStatus}.`);
  }

  const updatedRelease = await client.updatePhasedRelease(phasedRelease.id, targetStatus);

  return createRolloutChange(
    'ios',
    action,
    true,
    `Phased release ${updatedRelease.state ?? targetStatus}.`,
  );
}

async function scheduleIosPhasedRelease(
  client: AppleReleaseClient,
  versionId: string,
  phasedRelease: ApplePhasedRelease | null,
): Promise<RolloutChange> {
  const hasPhasedRelease = phasedRelease != null;

  if (hasPhasedRelease) {
    return createRolloutChange(
      'ios',
      'schedule',
      false,
      `Phased release already scheduled (${phasedRelease.state ?? 'unknown'}).`,
    );
  }

  const created = await client.createPhasedRelease(versionId);

  return createRolloutChange(
    'ios',
    'schedule',
    true,
    `Phased release scheduled (${created.state ?? 'INACTIVE'}).`,
  );
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/phasedreleasestate */
function pickPhasedReleaseTarget(action: 'hold' | 'resume' | 'complete'): PhasedReleaseChange {
  switch (action) {
    case 'hold':
      return 'PAUSED';
    case 'resume':
      return 'ACTIVE';
    case 'complete':
      return 'COMPLETE';
  }
}

async function changeAndroidRollout(
  app: AndroidAppSettings,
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

  const loadServiceAccountKey = dependencies.loadServiceAccountKey ?? loadGoogleCredentials;
  const serviceAccountKey = await loadServiceAccountKey(app.packageName);
  const createPlayEditClient = dependencies.createPlayEditClient ?? createPlayClient;
  const requestedRollout: PlayRolloutRequest = {
    packageName: app.packageName,
    track: app.track,
    status: pickPlayRolloutStatus(action),
  };
  const versionCode = dependencies.versionCode;
  const hasVersionCode = versionCode != null;

  if (hasVersionCode) {
    requestedRollout.versionCode = versionCode;
  }

  const updatedRelease = await setPlayRollout(
    createPlayEditClient(serviceAccountKey),
    requestedRollout,
  );
  const servingRelease = updatedRelease.releases.find(function isServing(release) {
    return (
      release.status == 'halted' || release.status == 'inProgress' || release.status == 'completed'
    );
  });

  return createRolloutChange(
    'android',
    action,
    true,
    describeServingRelease(updatedRelease.track, servingRelease),
  );
}

function pickPlayRolloutStatus(action: 'hold' | 'resume' | 'complete'): PlayRolloutStatus {
  switch (action) {
    case 'hold':
      return 'halted';
    case 'resume':
      return 'resume';
    case 'complete':
      return 'completed';
  }
}

function describeServingRelease(track: string, servingRelease: PlayRelease | undefined): string {
  const hasNoServingRelease = servingRelease == null;

  if (hasNoServingRelease) {
    return `Track ${track}: updated`;
  }

  return `Track ${track}: ${servingRelease.status} ${servingRelease.versionCodes.join(', ')}`.trim();
}

function createRolloutChange(
  platform: Platform,
  action: RolloutChangeAction,
  changed: boolean,
  detail: string,
): RolloutChange {
  return { platform, action, changed, detail, manualBlockers: [] };
}
