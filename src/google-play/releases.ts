// Google Play stays behind the SDK. One adapter, one release path.

import { createReadStream } from 'node:fs';

import type { AndroidAppSettings } from '#src/settings/android-app';
import {
  type PlayEditClient,
  type PlayTrackStatus,
  requireEditId,
  type PlayRelease,
} from '#src/google-play/client';
import { getTrackInEdit, listTracksInEdit, PLAY_INTERNAL_TRACK } from '#src/google-play/tracks';

export interface PlayReleaseRequest {
  app: AndroidAppSettings;
  aabPath: string;
  /** The R8 mapping file of the same build, or null when the build was not minified. */
  mappingPath: string | null;
  /** The version code upload stamped into the bundle; Play must report the same one. */
  versionCode: number;
}

export interface PlayPromotionRequest {
  app: AndroidAppSettings;
  versionCode: string;
  fromTrack: string;
}

export type PlayRolloutStatus = 'halted' | 'resume' | 'completed';

export interface PlayRolloutRequest {
  packageName: string;
  track: string;
  status: PlayRolloutStatus;
  versionCode?: string;
}

/**
 * Change the status of the current Play release and commit the edit.
 *
 * @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits.tracks/update
 * @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits/validate
 * @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits/commit
 */
export async function setPlayRollout(
  client: PlayEditClient,
  rolloutRequest: PlayRolloutRequest,
): Promise<PlayTrackStatus> {
  const edit = await client.edits.insert({ packageName: rolloutRequest.packageName });
  const editId = requireEditId(edit);
  const current = await getTrackInEdit({
    client,
    packageName: rolloutRequest.packageName,
    editId,
    track: rolloutRequest.track,
  });
  const target = current.releases.find(function isTarget(release) {
    const hasRequestedVersionCode =
      rolloutRequest.versionCode == null ||
      release.versionCodes.includes(rolloutRequest.versionCode);
    const isRollout = release.status == 'inProgress' || release.status == 'halted';

    return hasRequestedVersionCode && isRollout;
  });

  if (target == null) {
    throw new Error(`No active rollout on the ${rolloutRequest.track} track to change.`);
  }

  const desiredStatus = pickNextPlayStatus(rolloutRequest.status, target);
  const releases = current.releases.map(function changeStatus(release) {
    const isTargetRelease = release == target;

    const isCompletedRelease = desiredStatus == 'completed';

    // A completed release serves every user, so Play rejects a userFraction on it.
    if (isTargetRelease && isCompletedRelease) {
      const { userFraction: _stagedFraction, ...fullRelease } = release;

      return { ...fullRelease, status: desiredStatus };
    }

    if (isTargetRelease) {
      return { ...release, status: desiredStatus };
    }

    return release;
  });

  await client.edits.tracks.update({
    packageName: rolloutRequest.packageName,
    editId,
    track: current.track,
    requestBody: { track: current.track, releases },
  });
  await client.edits.validate({ packageName: rolloutRequest.packageName, editId });
  await client.edits.commit({
    packageName: rolloutRequest.packageName,
    editId,
    changesInReviewBehavior: 'ERROR_IF_IN_REVIEW',
  });

  return { track: current.track, releases };
}

function pickNextPlayStatus(
  status: PlayRolloutStatus,
  release: PlayRelease,
): 'halted' | 'inProgress' | 'completed' {
  if (status != 'resume') {
    return status;
  }

  // A staged release resumes at its fraction; a halted full release resumes at 100%.
  if (release.userFraction != null) {
    return 'inProgress';
  }

  return 'completed';
}

/**
 * Uploads the bundle and its R8 mapping file, then releases it to the internal track at 100%.
 * The mapping file lets Play show readable Java and Kotlin names in crash reports.
 *
 * @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits/insert
 * @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits.bundles/upload
 * @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits.deobfuscationfiles/upload
 * @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits.tracks/update
 * @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits/validate
 * @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits/commit
 */
export async function releaseToPlay(
  client: PlayEditClient,
  releaseRequest: PlayReleaseRequest,
): Promise<string> {
  const edit = await client.edits.insert({ packageName: releaseRequest.app.packageName });
  const editId = requireEditId(edit);

  const uploaded = await client.edits.bundles.upload({
    packageName: releaseRequest.app.packageName,
    editId,
    media: { mimeType: 'application/octet-stream', body: createReadStream(releaseRequest.aabPath) },
  });
  // Play reads the version code from the bundle itself.
  const versionCode = uploaded.data.versionCode;

  // Stop before validate and commit, so a wrong bundle never reaches a track.
  if (versionCode != releaseRequest.versionCode) {
    throw new Error(
      `Play read version code ${String(versionCode)} from the bundle, not ${String(releaseRequest.versionCode)}. Check versionCode in android/app/build.gradle.`,
    );
  }

  const mappingPath = releaseRequest.mappingPath;

  if (mappingPath != null) {
    await client.edits.deobfuscationfiles.upload({
      packageName: releaseRequest.app.packageName,
      editId,
      apkVersionCode: versionCode,
      deobfuscationFileType: 'proguard',
      media: { mimeType: 'application/octet-stream', body: createReadStream(mappingPath) },
    });
  }

  const waitingDrafts = await listWaitingDrafts(client, {
    packageName: releaseRequest.app.packageName,
    editId,
    track: PLAY_INTERNAL_TRACK,
    versionCode: String(versionCode),
  });
  const uploadedRelease = createPlayRelease(
    String(versionCode),
    releaseRequest.app.releaseNotes,
    undefined,
  );

  await client.edits.tracks.update({
    packageName: releaseRequest.app.packageName,
    editId,
    track: PLAY_INTERNAL_TRACK,
    requestBody: {
      track: PLAY_INTERNAL_TRACK,
      releases: [uploadedRelease, ...waitingDrafts],
    },
  });

  await client.edits.validate({ packageName: releaseRequest.app.packageName, editId });

  await client.edits.commit({
    packageName: releaseRequest.app.packageName,
    editId,
    changesInReviewBehavior: 'ERROR_IF_IN_REVIEW',
  });

  return String(versionCode);
}

/**
 * Moves a version code that upload put on the internal track to the configured track,
 * at the configured rollout fraction.
 *
 * @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits.tracks/get
 * @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits.tracks/update
 * @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits/commit
 */
export async function promotePlayRelease(
  client: PlayEditClient,
  promotionRequest: PlayPromotionRequest,
): Promise<PlayTrackStatus> {
  const app = promotionRequest.app;
  const versionCode = promotionRequest.versionCode;
  const edit = await client.edits.insert({ packageName: app.packageName });
  const editId = requireEditId(edit);
  const fromTrack = promotionRequest.fromTrack;
  const fromTrackInEdit = await getTrackInEdit({
    client,
    packageName: app.packageName,
    editId,
    track: fromTrack,
  });
  const sourceRelease = fromTrackInEdit.releases.find(function hasVersionCode(release) {
    return release.versionCodes.includes(versionCode);
  });

  if (sourceRelease == null) {
    throw new Error(describeMissingPromotion(versionCode, fromTrack));
  }

  const waitingDrafts = await listWaitingDrafts(client, {
    packageName: app.packageName,
    editId,
    track: app.track,
    versionCode,
  });
  const promotedRelease: PlayRelease = {
    ...pickDetailsToPromote(sourceRelease),
    ...createPlayRelease(versionCode, app.releaseNotes, app.rolloutFraction),
  };
  const releases = [promotedRelease, ...waitingDrafts];

  await client.edits.tracks.update({
    packageName: app.packageName,
    editId,
    track: app.track,
    requestBody: { track: app.track, releases },
  });
  await client.edits.validate({ packageName: app.packageName, editId });
  await client.edits.commit({
    packageName: app.packageName,
    editId,
    changesInReviewBehavior: 'ERROR_IF_IN_REVIEW',
  });

  return { track: app.track, releases };
}

/** The name, notes and update priority follow the release; its status, fraction and countries belong to the old track. */
function pickDetailsToPromote(sourceRelease: PlayRelease): Partial<PlayRelease> {
  const {
    status: _oldStatus,
    userFraction: _oldFraction,
    countryTargeting: _oldCountries,
    ...detailsToPromote
  } = sourceRelease;

  return detailsToPromote;
}

interface NewReleaseLocation {
  packageName: string;
  editId: string;
  track: string;
  versionCode: string;
}

/**
 * The other drafts on the track. They reach no users yet, so a new release must not delete them.
 * Reads every track, because a track that was never used has nothing to get.
 */
async function listWaitingDrafts(
  client: PlayEditClient,
  { packageName, editId, track, versionCode }: NewReleaseLocation,
): Promise<PlayRelease[]> {
  const playTracks = await listTracksInEdit(client, { packageName, editId });
  const releaseTrack = playTracks.find(function isReleaseTrack(playTrack) {
    return playTrack.track == track;
  });

  if (releaseTrack == null) {
    return [];
  }

  return releaseTrack.releases.filter(function isOtherDraft(release) {
    return release.status == 'draft' && !release.versionCodes.includes(versionCode);
  });
}

function describeMissingPromotion(versionCode: string, fromTrack: string): string {
  if (fromTrack == PLAY_INTERNAL_TRACK) {
    return `Version code ${versionCode} is not on the internal track. Run launch upload --platform android first.`;
  }

  return `Version code ${versionCode} is not on the ${fromTrack} track.`;
}

function createPlayRelease(
  versionCode: string,
  releaseNotes: Record<string, string> | undefined,
  rolloutFraction: number | undefined,
): PlayRelease {
  const release: PlayRelease = {
    versionCodes: [versionCode],
    status: 'completed',
  };

  if (rolloutFraction != null) {
    release.status = 'inProgress';
    release.userFraction = rolloutFraction;
  }

  if (releaseNotes != null) {
    release.releaseNotes = Object.entries(releaseNotes).map(function listReleaseNote([
      language,
      releaseNote,
    ]) {
      return { language, text: releaseNote };
    });
  }

  return release;
}
