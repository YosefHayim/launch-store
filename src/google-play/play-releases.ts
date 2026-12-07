// Google Play stays behind the SDK. One adapter, one release path.

import { createReadStream } from 'node:fs';
import type { ReadStream } from 'node:fs';

import { androidpublisher, auth, type androidpublisher_v3 } from '@googleapis/androidpublisher';

import type { AndroidAppSettings } from '#src/settings/launch-settings';
import { parseDocument, requireFields, pickString } from '#src/unknown-fields';

/** upload always lands a new bundle here first; submit promotes it to the configured track. */
export const PLAY_INTERNAL_TRACK = 'internal';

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

export interface PlayReleaseNotes {
  language: string;
  text: string;
}

export interface PlayRelease {
  versionCodes: string[];
  status: string;
  userFraction?: number;
  releaseNotes?: PlayReleaseNotes[];
}

export interface PlayTrackStatus {
  track: string;
  releases: PlayRelease[];
}

export type PlayRolloutStatus = 'halted' | 'resume' | 'completed';

export interface PlayRolloutRequest {
  packageName: string;
  track: string;
  status: PlayRolloutStatus;
  versionCode?: string;
}

export interface PlayEditClient {
  edits: {
    /** @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits/insert */
    insert(appPackage: { packageName: string }): Promise<{ data: { id?: string | null } }>;

    /** @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits/validate */
    validate(editToValidate: { packageName: string; editId: string }): Promise<unknown>;

    bundles: {
      /** @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits.bundles/list */
      list(editLookup: { packageName: string; editId: string }): Promise<{ data: unknown }>;

      /** @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits.bundles/upload */
      upload(bundleUpload: {
        packageName: string;
        editId: string;
        media: { mimeType: string; body: ReadStream };
      }): Promise<{ data: { versionCode?: number | null } }>;
    };

    deobfuscationfiles: {
      /** @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits.deobfuscationfiles/upload */
      upload(mappingUpload: {
        packageName: string;
        editId: string;
        apkVersionCode: number;
        deobfuscationFileType: 'proguard';
        media: { mimeType: string; body: ReadStream };
      }): Promise<unknown>;
    };

    tracks: {
      /** @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits.tracks/get */
      get(trackLookup: {
        packageName: string;
        editId: string;
        track: string;
      }): Promise<{ data: unknown }>;

      /** @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits.tracks/list */
      list(editLookup: { packageName: string; editId: string }): Promise<{ data: unknown }>;

      /** @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits.tracks/update */
      update(trackUpdate: {
        packageName: string;
        editId: string;
        track: string;
        requestBody: {
          track: string;
          releases: PlayRelease[];
        };
      }): Promise<unknown>;
    };

    /** @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits/commit */
    commit(editCommit: {
      packageName: string;
      editId: string;
      changesInReviewBehavior: 'ERROR_IF_IN_REVIEW';
    }): Promise<unknown>;
  };
}

/** The official Android Publisher SDK, signed in with the Play service account. */
export function createAndroidPublisher(
  serviceAccountKey: string,
): androidpublisher_v3.Androidpublisher {
  const credentials = parseServiceAccountKey(serviceAccountKey);
  const googleAuth = new auth.GoogleAuth({
    credentials,
    scopes: ['https://www.googleapis.com/auth/androidpublisher'],
  });

  return androidpublisher({ version: 'v3', auth: googleAuth });
}

export function createPlayClient(serviceAccountKey: string): PlayEditClient {
  const client = createAndroidPublisher(serviceAccountKey);

  // Adapt overloaded SDK methods to the one call shape this CLI uses.
  return {
    edits: {
      async insert(appPackage) {
        return client.edits.insert(appPackage);
      },
      async validate(editToValidate) {
        await client.edits.validate(editToValidate);
      },
      bundles: {
        async list(editLookup) {
          return client.edits.bundles.list(editLookup);
        },
        async upload(bundleUpload) {
          return client.edits.bundles.upload(bundleUpload);
        },
      },
      deobfuscationfiles: {
        async upload(mappingUpload) {
          await client.edits.deobfuscationfiles.upload(mappingUpload);
        },
      },
      tracks: {
        async get(trackLookup) {
          return client.edits.tracks.get(trackLookup);
        },
        async list(editLookup) {
          return client.edits.tracks.list(editLookup);
        },
        async update(trackUpdate) {
          await client.edits.tracks.update(trackUpdate);
        },
      },
      async commit(editCommit) {
        await client.edits.commit(editCommit);
      },
    },
  };
}

/**
 * @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits/insert
 * @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits.tracks/get
 */
export async function getPlayTrack(
  client: PlayEditClient,
  packageName: string,
  track: string,
): Promise<PlayTrackStatus> {
  // A read opens an edit but never validates, commits, or publishes it.
  const edit = await client.edits.insert({ packageName });

  return getTrackInEdit(client, packageName, requireEditId(edit), track);
}

/**
 * Every track of the app with its releases, the release history Play keeps.
 *
 * @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits/insert
 * @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits.tracks/list
 */
export async function listPlayTracks(
  client: PlayEditClient,
  packageName: string,
): Promise<PlayTrackStatus[]> {
  // A read opens an edit but never validates, commits, or publishes it.
  const edit = await client.edits.insert({ packageName });
  const tracksReply = await client.edits.tracks.list({ packageName, editId: requireEditId(edit) });
  const fields = requireFields(tracksReply.data, 'Play track list');
  const listedTracks = fields['tracks'];
  const hasTrackList = Array.isArray(listedTracks);

  if (!hasTrackList) {
    return [];
  }

  return listedTracks.map(function parseListedTrack(listedTrack: unknown) {
    const trackFields = requireFields(listedTrack, 'Play track');

    return {
      track: pickString(trackFields, 'track') ?? 'unknown',
      releases: parsePlayReleases(trackFields['releases']),
    };
  });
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
  const current = await getTrackInEdit(
    client,
    rolloutRequest.packageName,
    editId,
    rolloutRequest.track,
  );
  const target = current.releases.find(function isTarget(release) {
    const hasRequestedVersionCode =
      rolloutRequest.versionCode == null ||
      release.versionCodes.includes(rolloutRequest.versionCode);
    const isRollout = release.status == 'inProgress' || release.status == 'halted';

    return hasRequestedVersionCode && isRollout;
  });
  const hasNoTarget = target == null;

  if (hasNoTarget) {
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
  const isResume = status == 'resume';

  if (!isResume) {
    return status;
  }

  // A staged release resumes at its fraction; a halted full release resumes at 100%.
  const isStagedRelease = release.userFraction != null;

  if (isStagedRelease) {
    return 'inProgress';
  }

  return 'completed';
}

/**
 * The highest version code Play has for the app: every uploaded bundle, and every
 * version code on any track (which also covers older APK releases).
 * Returns null for an app with nothing uploaded yet.
 *
 * @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits/insert
 * @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits.bundles/list
 * @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits.tracks/list
 */
export async function findHighestPlayVersionCode(
  client: PlayEditClient,
  packageName: string,
): Promise<number | null> {
  // A read opens an edit but never validates, commits, or publishes it.
  const edit = await client.edits.insert({ packageName });
  const editId = requireEditId(edit);
  const bundlesReply = await client.edits.bundles.list({ packageName, editId });
  const tracksReply = await client.edits.tracks.list({ packageName, editId });
  const versionCodes = [
    ...listBundleVersionCodes(bundlesReply.data),
    ...listTrackVersionCodes(tracksReply.data),
  ];
  const hasNoVersionCodes = versionCodes.length == 0;

  if (hasNoVersionCodes) {
    return null;
  }

  return Math.max(...versionCodes);
}

function listBundleVersionCodes(bundlesDocument: unknown): number[] {
  const bundles = requireFields(bundlesDocument, 'Play bundle list')['bundles'];
  const hasBundleList = Array.isArray(bundles);

  if (!hasBundleList) {
    return [];
  }

  const versionCodes: number[] = [];

  for (const bundle of bundles) {
    const versionCode = requireFields(bundle, 'Play bundle')['versionCode'];
    const isVersionCode = Number.isInteger(versionCode);

    if (isVersionCode) {
      versionCodes.push(Number(versionCode));
    }
  }

  return versionCodes;
}

function listTrackVersionCodes(tracksDocument: unknown): number[] {
  const tracks = requireFields(tracksDocument, 'Play track list')['tracks'];
  const hasTrackList = Array.isArray(tracks);

  if (!hasTrackList) {
    return [];
  }

  return tracks.flatMap(function listReleasedVersionCodes(listedTrack: unknown) {
    const releases = parsePlayReleases(requireFields(listedTrack, 'Play track')['releases']);

    return releases.flatMap(function listWholeVersionCodes(release) {
      return release.versionCodes.map(Number).filter(Number.isInteger);
    });
  });
}

export function requireEditId(edit: { data: { id?: string | null } }): string {
  const editId = edit.data.id;
  const hasNoEditId = editId == null;

  if (hasNoEditId) {
    throw new Error('Google Play opened an edit without an id.');
  }

  return editId;
}

async function getTrackInEdit(
  client: PlayEditClient,
  packageName: string,
  editId: string,
  track: string,
): Promise<PlayTrackStatus> {
  const trackReply = await client.edits.tracks.get({ packageName, editId, track });
  const fields = requireFields(trackReply.data, 'Play track');

  return {
    track: pickString(fields, 'track') ?? track,
    releases: parsePlayReleases(fields['releases']),
  };
}

function parsePlayReleases(candidate: unknown): PlayRelease[] {
  const releases: PlayRelease[] = [];
  const hasReleaseList = Array.isArray(candidate);

  if (!hasReleaseList) {
    return releases;
  }

  for (const listedRelease of candidate) {
    const release = parsePlayRelease(listedRelease);
    const hasRelease = release != null;

    if (hasRelease) {
      releases.push(release);
    }
  }

  return releases;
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
  const isExpectedVersionCode = versionCode == releaseRequest.versionCode;

  // Stop before validate and commit, so a wrong bundle never reaches a track.
  if (!isExpectedVersionCode) {
    throw new Error(
      `Play read version code ${String(versionCode)} from the bundle, not ${String(releaseRequest.versionCode)}. Check versionCode in android/app/build.gradle.`,
    );
  }

  const mappingPath = releaseRequest.mappingPath;
  const hasMappingFile = mappingPath != null;

  if (hasMappingFile) {
    await client.edits.deobfuscationfiles.upload({
      packageName: releaseRequest.app.packageName,
      editId,
      apkVersionCode: versionCode,
      deobfuscationFileType: 'proguard',
      media: { mimeType: 'application/octet-stream', body: createReadStream(mappingPath) },
    });
  }

  await client.edits.tracks.update({
    packageName: releaseRequest.app.packageName,
    editId,
    track: PLAY_INTERNAL_TRACK,
    requestBody: {
      track: PLAY_INTERNAL_TRACK,
      releases: [
        createPlayRelease(String(versionCode), releaseRequest.app.releaseNotes, undefined),
      ],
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
  const fromTrackInEdit = await getTrackInEdit(client, app.packageName, editId, fromTrack);
  const hasVersionOnFromTrack = fromTrackInEdit.releases.some(function hasVersionCode(release) {
    return release.versionCodes.includes(versionCode);
  });

  if (!hasVersionOnFromTrack) {
    throw new Error(describeMissingPromotion(versionCode, fromTrack));
  }

  const releases = [createPlayRelease(versionCode, app.releaseNotes, app.rolloutFraction)];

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

function describeMissingPromotion(versionCode: string, fromTrack: string): string {
  const isFromInternalTrack = fromTrack == PLAY_INTERNAL_TRACK;

  if (isFromInternalTrack) {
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
  const isStagedRollout = rolloutFraction != null;

  if (isStagedRollout) {
    release.status = 'inProgress';
    release.userFraction = rolloutFraction;
  }

  const hasReleaseNotes = releaseNotes != null;

  if (hasReleaseNotes) {
    release.releaseNotes = Object.entries(releaseNotes).map(function listReleaseNote([
      language,
      releaseNote,
    ]) {
      return { language, text: releaseNote };
    });
  }

  return release;
}

function parsePlayRelease(candidate: unknown): PlayRelease | null {
  const fields = requireFields(candidate, 'Play release');
  const status = pickString(fields, 'status');
  const versionCodes = fields['versionCodes'];
  const hasStatusAndVersionCodes = status != null && Array.isArray(versionCodes);

  if (!hasStatusAndVersionCodes) {
    return null;
  }

  const release: PlayRelease = {
    status,
    versionCodes: pickVersionCodes(versionCodes),
  };
  const fraction = fields['userFraction'];
  const isStagedFraction = typeof fraction == 'number' && fraction > 0 && fraction < 1;

  if (isStagedFraction) {
    release.userFraction = fraction;
  }

  const releaseNotes = fields['releaseNotes'];
  const hasReleaseNoteList = Array.isArray(releaseNotes);

  if (hasReleaseNoteList) {
    release.releaseNotes = parsePlayReleaseNotes(releaseNotes);
  }

  return release;
}

function pickVersionCodes(candidates: readonly unknown[]): string[] {
  const versionCodes: string[] = [];

  for (const candidate of candidates) {
    const isVersionCode = typeof candidate == 'string' && candidate.length > 0;

    if (isVersionCode) {
      versionCodes.push(candidate);
    }
  }

  return versionCodes;
}

function parsePlayReleaseNotes(candidates: readonly unknown[]): PlayReleaseNotes[] {
  const notes: PlayReleaseNotes[] = [];

  for (const candidate of candidates) {
    const fields = requireFields(candidate, 'Play release note');
    const language = pickString(fields, 'language');
    const releaseNote = pickString(fields, 'text');
    const hasLanguageAndNote = language != null && releaseNote != null;

    if (hasLanguageAndNote) {
      notes.push({ language, text: releaseNote });
    }
  }

  return notes;
}

export function parseServiceAccountKey(serviceAccountKey: string): {
  client_email: string;
  private_key: string;
} {
  const label = 'Play service account';
  const fields = requireFields(parseDocument(serviceAccountKey, label), label);
  const clientEmail = pickString(fields, 'client_email');
  const privateKey = pickString(fields, 'private_key');
  const hasEmailAndKey = clientEmail != null && privateKey != null;

  if (!hasEmailAndKey) {
    throw new Error('The Play service account needs client_email and private_key.');
  }

  return { client_email: clientEmail, private_key: privateKey };
}
