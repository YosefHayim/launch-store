// Google Play stays behind the SDK. One adapter, one release path.

import { createReadStream } from 'node:fs';
import type { ReadStream } from 'node:fs';

import { androidpublisher, auth } from '@googleapis/androidpublisher';

import type { AndroidConfig } from '../types.ts';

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
    insert(params: { packageName: string }): Promise<{ data: { id?: string | null } }>;
    validate(params: { packageName: string; editId: string }): Promise<unknown>;
    bundles: {
      upload(params: {
        packageName: string;
        editId: string;
        media: { mimeType: string; body: ReadStream };
      }): Promise<{ data: { versionCode?: number | null } }>;
    };
    tracks: {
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

export async function releaseToPlay(
  client: PlayEditClient,
  input: PlayReleaseInput,
): Promise<string> {
  const edit = await client.edits.insert({ packageName: input.app.packageName });
  const editId = edit.data.id;
  const isMissing = editId == null;

  if (isMissing) {
    throw new Error('Google Play opened an edit without an id.');
  }

  const uploaded = await client.edits.bundles.upload({
    packageName: input.app.packageName,
    editId,
    media: { mimeType: 'application/octet-stream', body: createReadStream(input.aabPath) },
  });
  const versionCode = uploaded.data.versionCode ?? input.app.versionCode;
  const releases = readTrackReleases(input.app, versionCode);

  await client.edits.tracks.update({
    packageName: input.app.packageName,
    editId,
    track: input.app.track,
    requestBody: {
      track: input.app.track,
      releases,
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
  const fraction = app.rolloutFraction;

  if (fraction != null) {
    release.userFraction = fraction;
  }

  const notes = app.releaseNotes;

  if (notes != null) {
    release.releaseNotes = Object.entries(notes).map(function toNote(entry) {
      return { language: entry[0], text: entry[1] };
    });
  }

  return [release];
}

function readReleaseStatus(app: AndroidConfig): string {
  const hasFraction = app.rolloutFraction != null;

  if (hasFraction) {
    return 'inProgress';
  }

  return 'completed';
}

function readServiceAccount(text: string): { client_email: string; private_key: string } {
  let parsed: unknown;

  try {
    parsed = JSON.parse(text) as unknown;
  } catch (error) {
    throw new Error('The Play service account is not valid JSON.', { cause: error });
  }

  if (typeof parsed != 'object') {
    throw new Error('The Play service account must be a JSON object.');
  }

  if (parsed == null) {
    throw new Error('The Play service account must be a JSON object.');
  }

  if (Array.isArray(parsed)) {
    throw new Error('The Play service account must be a JSON object.');
  }

  const fields = parsed as Record<string, unknown>;
  const email = fields['client_email'];
  const privateKey = fields['private_key'];

  if (typeof email != 'string') {
    throw new Error('The Play service account needs client_email and private_key.');
  }

  if (typeof privateKey != 'string') {
    throw new Error('The Play service account needs client_email and private_key.');
  }

  return { client_email: email, private_key: privateKey };
}
