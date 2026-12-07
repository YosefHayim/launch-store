// launch release: publish what ship uploaded. iOS submits the processed build for
// App Store review; Android promotes the internal-track bundle to the configured track.

import {
  createAppleClient,
  pickAttribute,
  type AppleCredentials,
  type AppleReleaseClient,
} from '#src/apple/client';
import { confirmChange, type ChangeApproval } from '#src/confirm-change';
import {
  createPlayClient,
  PLAY_INTERNAL_TRACK,
  promotePlayRelease,
  type PlayEditClient,
} from '#src/google-play/play-releases';
import { loadGoogleCredentials } from '#src/keychain';
import { requireAndroidApp, requireIosApp } from '#src/settings/launch-settings';
import type {
  AndroidAppSettings,
  IosAppSettings,
  LaunchSettings,
  Platform,
} from '#src/settings/launch-settings';

export interface AppRelease {
  platform: Platform;
  released: boolean;
  details: string[];
}

export interface ReleaseDependencies {
  appleCredentials?: AppleCredentials;
  appleClient?: AppleReleaseClient;
  loadServiceAccountKey?: (packageName: string) => Promise<string>;
  createPlayEditClient?: (serviceAccountKey: string) => PlayEditClient;
  /** Play version code to promote; the settings file's versionCode when absent. */
  playVersionCode?: string;
  /** Play track the version code is promoted from; internal when absent. */
  playFromTrack?: string;
}

export async function releaseApp(
  settings: LaunchSettings,
  platform: Platform,
  approval: ChangeApproval,
  dependencies: ReleaseDependencies = {},
): Promise<AppRelease> {
  switch (platform) {
    case 'ios':
      return releaseIos(requireIosApp(settings), approval, dependencies);
    case 'android':
      return releaseAndroid(requireAndroidApp(settings), approval, dependencies);
  }
}

/**
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-builds
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-reviewsubmissions
 */
async function releaseIos(
  app: IosAppSettings,
  approval: ChangeApproval,
  dependencies: ReleaseDependencies,
): Promise<AppRelease> {
  const client =
    dependencies.appleClient ?? (await createAppleClient(dependencies.appleCredentials));
  const appleApp = await client.findApp(app.bundleId);
  const editableVersion = await client.findEditableVersion(appleApp.id, app.version);
  const isWaitingForDeveloperRelease =
    editableVersion != null &&
    pickAttribute(editableVersion, 'versionString') == app.version &&
    pickAttribute(editableVersion, 'appStoreState') == 'PENDING_DEVELOPER_RELEASE';

  if (isWaitingForDeveloperRelease) {
    return releaseApprovedIosVersion(client, app, editableVersion.id, approval);
  }

  // findBuild returns only builds App Store Connect finished processing.
  const build = await client.findBuild(appleApp.id, app.version, app.buildNumber);
  const hasNoProcessedBuild = build == null;
  const buildLabel = `${app.version} (build ${String(app.buildNumber)})`;

  if (hasNoProcessedBuild) {
    throw new Error(
      `No processed build ${buildLabel} in App Store Connect. Run launch ship --platform ios first.`,
    );
  }

  const releaseType = app.releaseType ?? 'afterApproval';

  await confirmChange(
    approval,
    `Submit ${app.name} ${buildLabel} for App Store review (release ${releaseType})?`,
  );

  const versionId = await client.ensureVersion(appleApp.id, app.version, build.id, releaseType);
  const reviewSubmissionId = await client.submitForReview(appleApp.id, versionId);

  return {
    platform: 'ios',
    released: true,
    details: [
      `Version ${buildLabel}`,
      `Release ${releaseType}`,
      `Review submission ${reviewSubmissionId}`,
    ],
  };
}

/**
 * Releases a version that App Review approved with releaseType 'manual'.
 *
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-appstoreversionreleaserequests
 */
async function releaseApprovedIosVersion(
  client: AppleReleaseClient,
  app: IosAppSettings,
  versionId: string,
  approval: ChangeApproval,
): Promise<AppRelease> {
  await confirmChange(approval, `Release ${app.name} ${app.version} to the App Store now?`);
  await client.request('POST', '/appStoreVersionReleaseRequests', {
    data: {
      type: 'appStoreVersionReleaseRequests',
      relationships: {
        appStoreVersion: { data: { type: 'appStoreVersions', id: versionId } },
      },
    },
  });

  return {
    platform: 'ios',
    released: true,
    details: [`Version ${app.version}`, 'Released to the App Store after approval'],
  };
}

async function releaseAndroid(
  app: AndroidAppSettings,
  approval: ChangeApproval,
  dependencies: ReleaseDependencies,
): Promise<AppRelease> {
  const versionCode = dependencies.playVersionCode ?? String(app.versionCode);
  const fromTrack = dependencies.playFromTrack ?? PLAY_INTERNAL_TRACK;
  const isAlreadyOnTargetTrack = app.track == fromTrack;

  if (isAlreadyOnTargetTrack) {
    return {
      platform: 'android',
      released: false,
      details: [`Track ${fromTrack} already has version code ${versionCode}.`],
    };
  }

  const rolloutPercent = describeRolloutPercent(app.rolloutFraction);

  await confirmChange(
    approval,
    `Promote ${app.packageName} version code ${versionCode} from ${fromTrack} to ${app.track} at ${rolloutPercent}?`,
  );

  const loadServiceAccountKey = dependencies.loadServiceAccountKey ?? loadGoogleCredentials;
  const serviceAccountKey = await loadServiceAccountKey(app.packageName);
  const createPlayEditClient = dependencies.createPlayEditClient ?? createPlayClient;

  await promotePlayRelease(createPlayEditClient(serviceAccountKey), {
    app,
    versionCode,
    fromTrack,
  });

  return {
    platform: 'android',
    released: true,
    details: [`Version code ${versionCode}`, `Track ${app.track} at ${rolloutPercent}`],
  };
}

function describeRolloutPercent(fraction: number | undefined): string {
  const isFullRollout = fraction == null;

  if (isFullRollout) {
    return '100%';
  }

  return `${String(fraction * 100)}%`;
}
