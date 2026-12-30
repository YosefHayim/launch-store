import type { ReadStream } from 'node:fs';

import { androidpublisher, auth, type androidpublisher_v3 } from '@googleapis/androidpublisher';
import { parseDocument, requireFields, pickString } from '#src/unknown-fields';

export interface PlayReleaseNotes {
  language: string;
  text: string;
}

/** @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits.tracks#countrytargeting */
export interface PlayCountryTargeting {
  countries?: string[];
  includeRestOfWorld?: boolean;
}

/**
 * Every detail Play has of a release. A rollout change sends the release back, so a detail
 * that is missing here could be lost.
 * @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits.tracks#release
 */
export interface PlayRelease {
  name?: string;
  versionCodes: string[];
  status: string;
  userFraction?: number;
  releaseNotes?: PlayReleaseNotes[];
  countryTargeting?: PlayCountryTargeting;
  inAppUpdatePriority?: number;
}

export interface PlayTrackStatus {
  track: string;
  releases: PlayRelease[];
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

export function requireEditId(edit: { data: { id?: string | null } }): string {
  const editId = edit.data.id;

  if (editId == null) {
    throw new Error('Google Play opened an edit without an id.');
  }

  return editId;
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
