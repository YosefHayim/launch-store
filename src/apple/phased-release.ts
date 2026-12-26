// Apple's phased release: an update reaches more users each day for seven days.

import { type AppleRequestClient, isMissingResource } from '#src/apple/client';
import {
  type AppleResource,
  pickAttribute,
  pickCreatedResource,
  pickSingleResource,
} from '#src/apple/documents';

export interface ApplePhasedRelease {
  id: string;
  state: string | null;
}

export type PhasedReleaseChange = 'PAUSED' | 'ACTIVE' | 'COMPLETE';

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-appstoreversions-_id_-appstoreversionphasedrelease */
export async function getPhasedRelease(
  client: AppleRequestClient,
  versionId: string,
): Promise<ApplePhasedRelease | null> {
  try {
    const phasedReleaseDocument = await client.request(
      'GET',
      `/appStoreVersions/${versionId}/appStoreVersionPhasedRelease?fields[appStoreVersionPhasedReleases]=phasedReleaseState`,
    );
    const phasedRelease = pickSingleResource(phasedReleaseDocument);

    if (phasedRelease == null) {
      return null;
    }

    return parsePhasedRelease(phasedRelease);
  } catch (error) {
    if (isMissingResource(error)) {
      return null;
    }

    throw error;
  }
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-appstoreversionphasedreleases */
export async function createPhasedRelease(
  client: AppleRequestClient,
  versionId: string,
): Promise<ApplePhasedRelease> {
  const createdRelease = await client.request('POST', '/appStoreVersionPhasedReleases', {
    data: {
      type: 'appStoreVersionPhasedReleases',
      attributes: { phasedReleaseState: 'INACTIVE' },
      relationships: {
        appStoreVersion: { data: { type: 'appStoreVersions', id: versionId } },
      },
    },
  });

  return parsePhasedRelease(pickCreatedResource(createdRelease));
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-appstoreversionphasedreleases-_id_ */
export async function updatePhasedRelease(
  client: AppleRequestClient,
  releaseId: string,
  targetStatus: PhasedReleaseChange,
): Promise<ApplePhasedRelease> {
  const updatedDocument = await client.request(
    'PATCH',
    `/appStoreVersionPhasedReleases/${releaseId}`,
    {
      data: {
        id: releaseId,
        type: 'appStoreVersionPhasedReleases',
        attributes: { phasedReleaseState: targetStatus },
      },
    },
  );
  const updatedRelease = pickSingleResource(updatedDocument);

  if (updatedRelease == null) {
    throw new Error('App Store Connect returned no phased release.');
  }

  return parsePhasedRelease(updatedRelease);
}

function parsePhasedRelease(phasedRelease: AppleResource): ApplePhasedRelease {
  return { id: phasedRelease.id, state: pickAttribute(phasedRelease, 'phasedReleaseState') };
}
