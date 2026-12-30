// Where one app version stands in the App Store right now: state, build, review and rollout.

import { type AppleRequestClient, listAllAppleResources } from '#src/apple/connection/client';
import { pickAttribute, pickResources, pickSingleResource } from '#src/apple/connection/documents';
import { getPhasedRelease } from '#src/apple/versions/phased-release';

export interface AppleLiveStatus {
  appId: string | null;
  version: string | null;
  appStoreState: string | null;
  releaseType: string | null;
  buildNumber: string | null;
  buildProcessingState: string | null;
  reviewState: string | null;
  phasedReleaseState: string | null;
}

/**
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-appstoreversions
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-appstoreversions-_id_-build
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-reviewsubmissions
 */
export async function getStoreStatus(
  client: AppleRequestClient,
  appId: string,
  version: string,
): Promise<AppleLiveStatus> {
  const versions = await listAllAppleResources(
    client,
    `/apps/${appId}/appStoreVersions?limit=50&fields[appStoreVersions]=versionString,appStoreState,releaseType`,
  );
  const wantedVersion = versions.find(function hasVersionString(listedVersion) {
    return pickAttribute(listedVersion, 'versionString') == version;
  });
  // An app version the store does not know yet shows the first version Apple lists.
  const shownVersion = wantedVersion ?? versions[0];

  if (shownVersion == null) {
    return {
      appId,
      version: null,
      appStoreState: null,
      releaseType: null,
      buildNumber: null,
      buildProcessingState: null,
      reviewState: null,
      phasedReleaseState: null,
    };
  }

  const buildDocument = await client.request(
    'GET',
    `/appStoreVersions/${shownVersion.id}/build?fields[builds]=version,processingState`,
  );
  const build = pickSingleResource(buildDocument);

  const submissionsDocument = await client.request(
    'GET',
    `/apps/${appId}/reviewSubmissions?limit=1&sort=-createdDate&fields[reviewSubmissions]=state`,
  );
  const newestSubmission = pickResources(submissionsDocument)[0];

  const phasedRelease = await getPhasedRelease(client, shownVersion.id);

  return {
    appId,
    version: pickAttribute(shownVersion, 'versionString'),
    appStoreState: pickAttribute(shownVersion, 'appStoreState'),
    releaseType: pickAttribute(shownVersion, 'releaseType'),
    buildNumber: pickAttribute(build, 'version'),
    buildProcessingState: pickAttribute(build, 'processingState'),
    reviewState: pickAttribute(newestSubmission, 'state'),
    phasedReleaseState: phasedRelease?.state ?? null,
  };
}
