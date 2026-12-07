// launch submit: send what launch upload put in the stores to review. iOS submits the
// processed build for App Store review; Android promotes the internal-track bundle to the
// configured track, where Google reviews it.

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

export interface AppSubmission {
  platform: Platform;
  submitted: boolean;
  details: string[];
}

export interface SubmitDependencies {
  appleCredentials?: AppleCredentials;
  appleClient?: AppleReleaseClient;
  loadServiceAccountKey?: (packageName: string) => Promise<string>;
  createPlayEditClient?: (serviceAccountKey: string) => PlayEditClient;
  /** Play version code to promote; the settings file's versionCode when absent. */
  playVersionCode?: string;
  /** Play track the version code is promoted from; internal when absent. */
  playFromTrack?: string;
}

export async function submitApp(
  settings: LaunchSettings,
  platform: Platform,
  approval: ChangeApproval,
  dependencies: SubmitDependencies = {},
): Promise<AppSubmission> {
  switch (platform) {
    case 'ios':
      return submitIos(requireIosApp(settings), approval, dependencies);
    case 'android':
      return submitAndroid(requireAndroidApp(settings), approval, dependencies);
  }
}

/**
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-builds
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-reviewsubmissions
 */
async function submitIos(
  app: IosAppSettings,
  approval: ChangeApproval,
  dependencies: SubmitDependencies,
): Promise<AppSubmission> {
  const client =
    dependencies.appleClient ?? (await createAppleClient(dependencies.appleCredentials));
  const appleApp = await client.findApp(app.bundleId);
  const editableVersion = await client.findEditableVersion(appleApp.id, app.version);
  const isWaitingForDeveloperRelease =
    editableVersion != null &&
    pickAttribute(editableVersion, 'versionString') == app.version &&
    pickAttribute(editableVersion, 'appStoreState') == 'PENDING_DEVELOPER_RELEASE';

  if (isWaitingForDeveloperRelease) {
    return {
      platform: 'ios',
      submitted: false,
      details: [`Version ${app.version} is already approved. Run launch release to publish it.`],
    };
  }

  // findBuild returns only builds App Store Connect finished processing.
  const build = await client.findBuild(appleApp.id, app.version, app.buildNumber);
  const hasNoProcessedBuild = build == null;
  const buildLabel = `${app.version} (build ${String(app.buildNumber)})`;

  if (hasNoProcessedBuild) {
    throw new Error(
      `No processed build ${buildLabel} in App Store Connect. Run launch upload --platform ios first.`,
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
    submitted: true,
    details: [
      `Version ${buildLabel}`,
      `Release ${releaseType}`,
      `Review submission ${reviewSubmissionId}`,
    ],
  };
}

async function submitAndroid(
  app: AndroidAppSettings,
  approval: ChangeApproval,
  dependencies: SubmitDependencies,
): Promise<AppSubmission> {
  const versionCode = dependencies.playVersionCode ?? String(app.versionCode);
  const fromTrack = dependencies.playFromTrack ?? PLAY_INTERNAL_TRACK;
  const isAlreadyOnTargetTrack = app.track == fromTrack;

  if (isAlreadyOnTargetTrack) {
    return {
      platform: 'android',
      submitted: false,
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
    submitted: true,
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
