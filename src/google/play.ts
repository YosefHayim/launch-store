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

export interface PlayEditClient {
  edits: {
    insert(params: { packageName: string }): Promise<{ data: { id?: string | null } }>;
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
          releases: { versionCodes: string[]; status: string }[];
        };
      }): Promise<unknown>;
    };
    commit(params: { packageName: string; editId: string }): Promise<unknown>;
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

  if (editId == null) {
    throw new Error('Google Play opened an edit without an id.');
  }

  const uploaded = await client.edits.bundles.upload({
    packageName: input.app.packageName,
    editId,
    media: { mimeType: 'application/octet-stream', body: createReadStream(input.aabPath) },
  });
  const versionCode = uploaded.data.versionCode ?? input.app.versionCode;
  await client.edits.tracks.update({
    packageName: input.app.packageName,
    editId,
    track: input.app.track,
    requestBody: {
      track: input.app.track,
      releases: [{ versionCodes: [String(versionCode)], status: 'completed' }],
    },
  });
  await client.edits.commit({ packageName: input.app.packageName, editId });

  return String(versionCode);
}

function readServiceAccount(text: string): { client_email: string; private_key: string } {
  let parsed: unknown;

  try {
    parsed = JSON.parse(text) as unknown;
  } catch (error) {
    throw new Error('The Play service account is not valid JSON.', { cause: error });
  }

  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('The Play service account must be a JSON object.');
  }

  const record = parsed as Record<string, unknown>;
  const email = record['client_email'];
  const privateKey = record['private_key'];

  if (typeof email !== 'string' || typeof privateKey !== 'string') {
    throw new Error('The Play service account needs client_email and private_key.');
  }

  return { client_email: email, private_key: privateKey };
}
