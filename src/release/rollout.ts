// Rollout control: hold, resume, complete, or schedule the current release on one store.

import { findApp } from '#src/apple/apps';
import { findEditableVersion } from '#src/apple/app-versions';
import {
  getPhasedRelease,
  updatePhasedRelease,
  createPhasedRelease,
  type ApplePhasedRelease,
  type PhasedReleaseChange,
} from '#src/apple/phased-release';
import { createAppleClient, type AppleRequestClient } from '#src/apple/client';
import { pickAttribute } from '#src/apple/documents';
import type { AppleCredentials } from '#src/apple/token';
import { createPlayClient, type PlayEditClient, type PlayRelease } from '#src/google-play/client';
import {
  setPlayRollout,
  type PlayRolloutRequest,
  type PlayRolloutStatus,
} from '#src/google-play/releases';
import { loadGoogleCredentials } from '#src/store-credentials';
import { PLAY_ROLLOUT_SCHEDULE, type ManualBlocker } from '#src/preflight/manual-blockers';
import { requireAndroidApp, requireIosApp } from '#src/settings/launch-settings';
import type { AndroidAppSettings } from '#src/settings/android-app';
import type { IosAppSettings } from '#src/settings/ios-app';
import type { LaunchSettings, Platform } from '#src/settings/launch-settings';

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
  appleClient?: AppleRequestClient;
  loadServiceAccountKey?: (packageName: string) => Promise<string>;
  createPlayEditClient?: (serviceAccountKey: string) => PlayEditClient;
  versionCode?: string;
}

interface ChangeRolloutOptions {
  settings: LaunchSettings;
  action: RolloutChangeAction;
  platform: Platform;
  dependencies?: RolloutDependencies | undefined;
}

export async function changeRollout({
  settings,
  action,
  platform,
  dependencies = {},
}: ChangeRolloutOptions): Promise<RolloutChange> {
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
  const storeApp = await findApp(client, app.bundleId);
  const version = await findEditableVersion(client, storeApp.id, app.version);
  const hasNoConfiguredVersion =
    version == null || pickAttribute(version, 'versionString') != app.version;

  if (hasNoConfiguredVersion) {
    throw new Error(`No App Store Connect version ${app.version} for ${app.bundleId}.`);
  }

  const phasedRelease = await getPhasedRelease(client, version.id);

  if (action == 'schedule') {
    return scheduleIosPhasedRelease(client, version.id, phasedRelease);
  }

  if (phasedRelease == null) {
    throw new Error(
      'No phased release for this version. Run rollout schedule --platform ios first.',
    );
  }

  const targetStatus = pickPhasedReleaseTarget(action);

  if (phasedRelease.state == targetStatus) {
    return createRolloutChange({
      platform: 'ios',
      action,
      changed: false,
      detail: `Phased release already ${targetStatus}.`,
    });
  }

  const updatedRelease = await updatePhasedRelease(client, phasedRelease.id, targetStatus);

  return createRolloutChange({
    platform: 'ios',
    action,
    changed: true,
    detail: `Phased release ${updatedRelease.state ?? targetStatus}.`,
  });
}

async function scheduleIosPhasedRelease(
  client: AppleRequestClient,
  versionId: string,
  phasedRelease: ApplePhasedRelease | null,
): Promise<RolloutChange> {
  if (phasedRelease != null) {
    return createRolloutChange({
      platform: 'ios',
      action: 'schedule',
      changed: false,
      detail: `Phased release already scheduled (${phasedRelease.state ?? 'unknown'}).`,
    });
  }

  const created = await createPhasedRelease(client, versionId);

  return createRolloutChange({
    platform: 'ios',
    action: 'schedule',
    changed: true,
    detail: `Phased release scheduled (${created.state ?? 'INACTIVE'}).`,
  });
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
  if (action == 'schedule') {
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

  if (versionCode != null) {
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

  return createRolloutChange({
    platform: 'android',
    action,
    changed: true,
    detail: describeServingRelease(updatedRelease.track, servingRelease),
  });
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
  if (servingRelease == null) {
    return `Track ${track}: updated`;
  }

  return `Track ${track}: ${servingRelease.status} ${servingRelease.versionCodes.join(', ')}`.trim();
}

interface CreateRolloutChangeOptions {
  platform: Platform;
  action: RolloutChangeAction;
  changed: boolean;
  detail: string;
}

function createRolloutChange({
  platform,
  action,
  changed,
  detail,
}: CreateRolloutChangeOptions): RolloutChange {
  return { platform, action, changed, detail, manualBlockers: [] };
}
