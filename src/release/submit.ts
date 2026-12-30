// launch submit: send what launch upload put in the stores to review. iOS submits the
// processed build for App Store review; Android promotes the internal-track bundle to the
// configured track, where Google reviews it.

import { findApp } from '#src/apple/apps';
import { findEditableVersion, ensureVersion } from '#src/apple/versions/app-versions';
import { submitForReview } from '#src/apple/versions/review-submission';
import type { AppleRequestClient } from '#src/apple/connection/client';
import { pickAttribute } from '#src/apple/connection/documents';
import type { AppleCredentials } from '#src/apple/connection/token';
import { confirmChange, type ChangeApproval } from '#src/confirm-change';
import type { PlayEditClient } from '#src/google-play/client';
import { getPlayTrack, PLAY_INTERNAL_TRACK } from '#src/google-play/tracks';
import { promotePlayRelease } from '#src/google-play/releases';
import { openAppleClient, openPlayClient } from '#src/release/sign-in';
import { requireUploadedBuild } from '#src/release/build-numbers';
import {
  isLocalAppVersionSource,
  requireAndroidApp,
  requireIosApp,
} from '#src/settings/launch-settings';
import type { LaunchSettings, Platform } from '#src/settings/launch-settings';

export interface AppSubmission {
  platform: Platform;
  submitted: boolean;
  details: string[];
}

export interface SubmitDependencies {
  appleCredentials?: AppleCredentials;
  appleClient?: AppleRequestClient;
  loadServiceAccountKey?: (packageName: string) => Promise<string>;
  createPlayEditClient?: (serviceAccountKey: string) => PlayEditClient;
  /**
   * Play version code to promote. When absent: the settings versionCode in local mode, and
   * the highest version code on the from track in remote mode.
   */
  playVersionCode?: string;
  /** Play track the version code is promoted from; internal when absent. */
  playFromTrack?: string;
}

interface SubmitAppOptions {
  settings: LaunchSettings;
  platform: Platform;
  approval: ChangeApproval;
  dependencies?: SubmitDependencies | undefined;
}

export async function submitApp({
  settings,
  platform,
  approval,
  dependencies = {},
}: SubmitAppOptions): Promise<AppSubmission> {
  switch (platform) {
    case 'ios':
      return submitIos(settings, approval, dependencies);
    case 'android':
      return submitAndroid(settings, approval, dependencies);
  }
}

/**
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-builds
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-reviewsubmissions
 */
async function submitIos(
  settings: LaunchSettings,
  approval: ChangeApproval,
  dependencies: SubmitDependencies,
): Promise<AppSubmission> {
  const app = requireIosApp(settings);
  const client = await openAppleClient(dependencies);
  const appleApp = await findApp(client, app.bundleId);
  const editableVersion = await findEditableVersion(client, appleApp.id, app.version);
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

  const build = await requireUploadedBuild({ client, appId: appleApp.id, iosApp: app, settings });
  const releaseType = app.releaseType ?? 'afterApproval';

  await confirmChange(
    approval,
    `Submit ${app.name} ${build.label} for App Store review (release ${releaseType})?`,
  );

  const versionId = await ensureVersion({
    client,
    appId: appleApp.id,
    versionString: app.version,
    buildId: build.id,
    releaseType,
  });
  const reviewSubmissionId = await submitForReview(client, appleApp.id, versionId);

  return {
    platform: 'ios',
    submitted: true,
    details: [
      `Version ${build.label}`,
      `Release ${releaseType}`,
      `Review submission ${reviewSubmissionId}`,
    ],
  };
}

async function submitAndroid(
  settings: LaunchSettings,
  approval: ChangeApproval,
  dependencies: SubmitDependencies,
): Promise<AppSubmission> {
  const app = requireAndroidApp(settings);
  const fromTrack = dependencies.playFromTrack ?? PLAY_INTERNAL_TRACK;

  if (app.track == fromTrack) {
    return {
      platform: 'android',
      submitted: false,
      details: [`Track ${fromTrack} is already the configured track.`],
    };
  }

  const play = await openPlayClient(app.packageName, dependencies);
  let versionCode = dependencies.playVersionCode ?? String(app.versionCode);
  const isNewestOnTrackWanted =
    dependencies.playVersionCode == null && !isLocalAppVersionSource(settings);

  if (isNewestOnTrackWanted) {
    versionCode = await findNewestVersionCodeOnTrack(play, app.packageName, fromTrack);
  }

  const rolloutPercent = describeRolloutPercent(app.rolloutFraction);

  await confirmChange(
    approval,
    `Promote ${app.packageName} version code ${versionCode} from ${fromTrack} to ${app.track} at ${rolloutPercent}?`,
  );

  await promotePlayRelease(play, {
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

/** The highest version code in any release on the track, which upload put there last. */
async function findNewestVersionCodeOnTrack(
  play: PlayEditClient,
  packageName: string,
  track: string,
): Promise<string> {
  const playTrack = await getPlayTrack(play, packageName, track);
  const versionCodes = playTrack.releases.flatMap(function listWholeVersionCodes(release) {
    return release.versionCodes.map(Number).filter(Number.isInteger);
  });

  if (versionCodes.length == 0) {
    throw new Error(
      `The ${track} track has no version code. Run launch upload --platform android first.`,
    );
  }

  return String(Math.max(...versionCodes));
}

function describeRolloutPercent(fraction: number | undefined): string {
  if (fraction == null) {
    return '100%';
  }

  // 0.07 * 100 is 7.000000000000001 in JavaScript; toFixed cuts that off.
  const percent = Number((fraction * 100).toFixed(4));

  return `${String(percent)}%`;
}
