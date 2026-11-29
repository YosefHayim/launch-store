// Google Play stays behind the SDK. One adapter, one release path.

import { createReadStream } from 'node:fs';
import type { ReadStream } from 'node:fs';

import { androidpublisher, auth } from '@googleapis/androidpublisher';

import type { AndroidConfig } from '../types.ts';
import { readJson, readObject, readText } from '../values.ts';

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
  const editId = edit.data.id;

  if (editId == null) {
    throw new Error('Google Play opened an edit without an id.');
  }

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
