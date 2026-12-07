// Play internal app sharing: upload an AAB and get a link testers can install from
// at once, with no track, edit, or review. Apple has no API for the same thing.

import { createReadStream, type ReadStream } from 'node:fs';

import type { androidpublisher_v3 } from '@googleapis/androidpublisher';

import { createAndroidPublisher } from '#src/google-play/play-releases';

type InternalSharingArtifact = androidpublisher_v3.Schema$InternalAppSharingArtifact;

export interface PlayAppSharingClient {
  internalappsharingartifacts: {
    /** @see https://developers.google.com/android-publisher/api-ref/rest/v3/internalappsharingartifacts/uploadbundle */
    uploadbundle(bundleUpload: {
      packageName: string;
      media: { mimeType: string; body: ReadStream };
    }): Promise<{ data: InternalSharingArtifact }>;
  };
}

/** The install link Play made for one uploaded bundle. */
export interface SharedBundle {
  downloadUrl: string;
  sha256: string | null;
  certificateFingerprint: string | null;
}

export interface SharedBundleUpload {
  packageName: string;
  aabPath: string;
}

export function createPlayAppSharingClient(serviceAccountKey: string): PlayAppSharingClient {
  const client = createAndroidPublisher(serviceAccountKey);

  // Adapt the overloaded SDK method to the one call shape this CLI uses.
  return {
    internalappsharingartifacts: {
      async uploadbundle(bundleUpload) {
        const sharingReply = await client.internalappsharingartifacts.uploadbundle(bundleUpload);

        return { data: sharingReply.data };
      },
    },
  };
}

export async function uploadSharedBundle(
  client: PlayAppSharingClient,
  bundleUpload: SharedBundleUpload,
): Promise<SharedBundle> {
  const sharingReply = await client.internalappsharingartifacts.uploadbundle({
    packageName: bundleUpload.packageName,
    media: { mimeType: 'application/octet-stream', body: createReadStream(bundleUpload.aabPath) },
  });
  const artifact = sharingReply.data;
  const downloadUrl = artifact.downloadUrl;
  const hasNoDownloadUrl = downloadUrl == null;

  if (hasNoDownloadUrl) {
    throw new Error(`Play accepted ${bundleUpload.aabPath} but returned no download link.`);
  }

  return {
    downloadUrl,
    sha256: artifact.sha256 ?? null,
    certificateFingerprint: artifact.certificateFingerprint ?? null,
  };
}
