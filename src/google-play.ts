// Google Play stays behind the SDK. One adapter, one release path.

import { createReadStream } from 'node:fs';
import type { ReadStream } from 'node:fs';

import { androidpublisher, auth } from '@googleapis/androidpublisher';

import type { AndroidConfig } from './launch-settings.ts';
import { readJson, readObject, readText } from './unknown-fields.ts';

export interface PlayReleaseInput {
  app: AndroidConfig;
  aabPath: string;
  serviceAccountJson: string;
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

export interface PlayRolloutInput {
  packageName: string;
  track: string;
  status: PlayRolloutStatus;
  versionCode?: string;
}

export interface PlayEditClient {
  edits: {
    /** @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits/insert */
    insert(params: { packageName: string }): Promise<{ data: { id?: string | null } }>;

    /** @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits/validate */
    validate(params: { packageName: string; editId: string }): Promise<unknown>;

    bundles: {
      /** @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits.bundles/upload */
      upload(params: {
        packageName: string;
        editId: string;
        media: { mimeType: string; body: ReadStream };
      }): Promise<{ data: { versionCode?: number | null } }>;
    };

    tracks: {
      /** @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits.tracks/get */
      get(params: {
        packageName: string;
        editId: string;
        track: string;
      }): Promise<{ data: unknown }>;

      /** @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits.tracks/update */
      update(params: {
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
    commit(params: {
      packageName: string;
      editId: string;
      changesInReviewBehavior: 'ERROR_IF_IN_REVIEW';
    }): Promise<unknown>;
  };
}

export function createPlayClient(serviceAccountJson: string): PlayEditClient {
  const credentials = readServiceAccount(serviceAccountJson);
  const googleAuth = new auth.GoogleAuth({
    credentials,
    scopes: ['https://www.googleapis.com/auth/androidpublisher'],
  });
  const client = androidpublisher({ version: 'v3', auth: googleAuth });

  // Adapt overloaded SDK methods to the one call shape this CLI uses.
  return {
    edits: {
      async insert(params) {
        return client.edits.insert(params);
      },
      async validate(params) {
        await client.edits.validate(params);
      },
      bundles: {
        async upload(params) {
          return client.edits.bundles.upload(params);
        },
      },
      tracks: {
        async get(params) {
          return client.edits.tracks.get(params);
        },
        async update(params) {
          await client.edits.tracks.update(params);
        },
      },
      async commit(params) {
        await client.edits.commit(params);
      },
    },
  };
}

/**
 * @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits/insert
 * @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits.tracks/get
 */
export async function readPlayTrack(
  client: PlayEditClient,
  packageName: string,
  track: string,
): Promise<PlayTrackStatus> {
  // A read opens an edit but never validates, commits, or publishes it.
  const edit = await client.edits.insert({ packageName });

  return readTrackState(client, packageName, requireEditId(edit), track);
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
  input: PlayRolloutInput,
): Promise<PlayTrackStatus> {
  const edit = await client.edits.insert({ packageName: input.packageName });
  const editId = requireEditId(edit);
  const current = await readTrackState(client, input.packageName, editId, input.track);
  const target = current.releases.find(function isTarget(release) {
    const codeMatches =
      input.versionCode == null || release.versionCodes.includes(input.versionCode);
    const isRollout = release.status == 'inProgress' || release.status == 'halted';

    return codeMatches && isRollout;
  });

  if (target == null) {
    throw new Error(`No active rollout on the ${input.track} track to change.`);
  }

  const desiredStatus = resolvePlayStatus(input.status, target);
  const releases = current.releases.map(function changeStatus(release) {
    return release == target ? { ...release, status: desiredStatus } : release;
  });

  await client.edits.tracks.update({
    packageName: input.packageName,
    editId,
    track: current.track,
    requestBody: { track: current.track, releases },
  });
  await client.edits.validate({ packageName: input.packageName, editId });
  await client.edits.commit({
    packageName: input.packageName,
    editId,
    changesInReviewBehavior: 'ERROR_IF_IN_REVIEW',
  });

  return { track: current.track, releases };
}

function resolvePlayStatus(
  status: PlayRolloutStatus,
  release: PlayRelease,
): 'halted' | 'inProgress' | 'completed' {
  if (status == 'resume') {
    // A staged release resumes at its fraction; a halted full release resumes at 100%.
    return release.userFraction == null ? 'completed' : 'inProgress';
  }

  return status;
}

function requireEditId(edit: { data: { id?: string | null } }): string {
  const editId = edit.data.id;

  if (editId == null) {
    throw new Error('Google Play opened an edit without an id.');
  }

  return editId;
}

async function readTrackState(
  client: PlayEditClient,
  packageName: string,
  editId: string,
  track: string,
): Promise<PlayTrackStatus> {
  const trackResult = await client.edits.tracks.get({ packageName, editId, track });
  const fields = readObject(trackResult.data, 'Play track');
  const releasesValue = fields['releases'];
  const releases: PlayRelease[] = [];

  if (Array.isArray(releasesValue)) {
    for (const value of releasesValue) {
      const release = readPlayRelease(value);

      if (release != null) {
        releases.push(release);
      }
    }
  }

  return {
    track: readText(fields, 'track') ?? track,
    releases,
  };
}

/**
 * @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits/insert
 * @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits.bundles/upload
 * @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits.tracks/update
 * @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits/validate
 * @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits/commit
 */
export async function releaseToPlay(
  client: PlayEditClient,
  input: PlayReleaseInput,
): Promise<string> {
  const edit = await client.edits.insert({ packageName: input.app.packageName });
  const editId = requireEditId(edit);

  const uploaded = await client.edits.bundles.upload({
    packageName: input.app.packageName,
    editId,
    media: { mimeType: 'application/octet-stream', body: createReadStream(input.aabPath) },
  });
  // Play assigns the version code from the bundle; config is the fallback.
  const versionCode = uploaded.data.versionCode ?? input.app.versionCode;

  await client.edits.tracks.update({
    packageName: input.app.packageName,
    editId,
    track: input.app.track,
    requestBody: {
      track: input.app.track,
      releases: readTrackReleases(input.app, versionCode),
    },
  });

  await client.edits.validate({ packageName: input.app.packageName, editId });

  await client.edits.commit({
    packageName: input.app.packageName,
    editId,
    changesInReviewBehavior: 'ERROR_IF_IN_REVIEW',
  });

  return String(versionCode);
}

function readTrackReleases(app: AndroidConfig, versionCode: number): PlayRelease[] {
  const release: PlayRelease = {
    versionCodes: [String(versionCode)],
    status: readReleaseStatus(app),
  };

  if (app.rolloutFraction != null) {
    release.userFraction = app.rolloutFraction;
  }

  if (app.releaseNotes != null) {
    const notes: PlayReleaseNotes[] = [];

    for (const [language, text] of Object.entries(app.releaseNotes)) {
      notes.push({ language, text });
    }

    release.releaseNotes = notes;
  }

  return [release];
}

function readReleaseStatus(app: AndroidConfig): string {
  if (app.rolloutFraction != null) {
    return 'inProgress';
  }

  return 'completed';
}

function readPlayRelease(value: unknown): PlayRelease | null {
  const fields = readObject(value, 'Play release');
  const status = readText(fields, 'status');
  const versionCodesValue = fields['versionCodes'];

  if (status == null || !Array.isArray(versionCodesValue)) {
    return null;
  }

  const release: PlayRelease = {
    status,
    versionCodes: readStringList(versionCodesValue),
  };
  const fraction = fields['userFraction'];

  if (typeof fraction == 'number' && fraction > 0 && fraction < 1) {
    release.userFraction = fraction;
  }

  const notesValue = fields['releaseNotes'];

  if (Array.isArray(notesValue)) {
    release.releaseNotes = readPlayReleaseNotes(notesValue);
  }

  return release;
}

function readStringList(values: readonly unknown[]): string[] {
  const list: string[] = [];

  for (const value of values) {
    if (typeof value == 'string' && value.length > 0) {
      list.push(value);
    }
  }

  return list;
}

function readPlayReleaseNotes(values: readonly unknown[]): PlayReleaseNotes[] {
  const notes: PlayReleaseNotes[] = [];

  for (const value of values) {
    const fields = readObject(value, 'Play release note');
    const language = readText(fields, 'language');
    const text = readText(fields, 'text');

    if (language != null && text != null) {
      notes.push({ language, text });
    }
  }

  return notes;
}

function readServiceAccount(text: string): { client_email: string; private_key: string } {
  const label = 'Play service account';
  const fields = readObject(readJson(text, label), label);
  const email = readText(fields, 'client_email');
  const privateKey = readText(fields, 'private_key');

  if (email == null || privateKey == null) {
    throw new Error('The Play service account needs client_email and private_key.');
  }

  return { client_email: email, private_key: privateKey };
}
