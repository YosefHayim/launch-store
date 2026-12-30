// The App Store versions of an app, such as 1.2.0, that a build is attached to for review.

import { type AppleRequestClient, listAllAppleResources } from '#src/apple/connection/client';
import {
  type AppleResource,
  pickAttribute,
  pickCreatedResource,
} from '#src/apple/connection/documents';
import type { AppReleaseType } from '#src/settings/ios-app';

/**
 * The states in which a version can still change. Until it leaves them, Apple takes no other
 * new version.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/appstoreversionstate
 */
export const EDITABLE_APP_VERSION_STATES = [
  'PREPARE_FOR_SUBMISSION',
  'DEVELOPER_REJECTED',
  'REJECTED',
  'METADATA_REJECTED',
  'INVALID_BINARY',
];

/**
 * The version with this version string, or another version that is still open. The caller
 * must compare the version string before it changes anything.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-appstoreversions
 */
export async function findEditableVersion(
  client: AppleRequestClient,
  appId: string,
  versionString: string,
): Promise<AppleResource | null> {
  // The app-scoped route is the documented way to list versions for one app.
  const versions = await listAllAppleResources(
    client,
    `/apps/${appId}/appStoreVersions?filter[platform]=IOS&limit=50&fields[appStoreVersions]=versionString,appStoreState`,
  );

  const matchingVersion = versions.find(function hasVersionString(version) {
    return pickAttribute(version, 'versionString') == versionString;
  });

  if (matchingVersion != null) {
    return matchingVersion;
  }

  const openVersion = versions.find(function isOpenVersion(version) {
    return EDITABLE_APP_VERSION_STATES.includes(pickAttribute(version, 'appStoreState') ?? '');
  });

  return openVersion ?? null;
}

interface EnsureVersionOptions {
  client: AppleRequestClient;
  appId: string;
  versionString: string;
  buildId?: string | undefined;
  releaseType?: AppReleaseType | undefined;
}

/**
 * The id of the version with this version string, created when Apple does not have it yet.
 * Stops when another version is open, so a build never lands on the wrong version.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-appstoreversions
 * @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-appstoreversions-_id_
 */
export async function ensureVersion({
  client,
  appId,
  versionString,
  buildId,
  releaseType = 'afterApproval',
}: EnsureVersionOptions): Promise<string> {
  const existingVersion = await findEditableVersion(client, appId, versionString);
  const appleReleaseType = pickAppleReleaseType(releaseType);
  let versionId: string;

  if (existingVersion != null) {
    const openVersionString = pickAttribute(existingVersion, 'versionString');

    if (openVersionString != versionString) {
      throw new Error(
        `App Store Connect has version ${String(openVersionString)} open, but launch.config.ts declares ${versionString}. Rename or remove the open version, then try again.`,
      );
    }

    versionId = existingVersion.id;
  } else {
    const createdVersion = await client.request('POST', '/appStoreVersions', {
      data: {
        type: 'appStoreVersions',
        attributes: { platform: 'IOS', versionString, releaseType: appleReleaseType },
        relationships: { app: { data: { type: 'apps', id: appId } } },
      },
    });

    versionId = pickCreatedResource(createdVersion).id;
  }

  const versionRelationships: { build?: { data: { type: 'builds'; id: string } } } = {};

  if (buildId != null) {
    versionRelationships.build = { data: { type: 'builds', id: buildId } };
  }

  await client.request('PATCH', `/appStoreVersions/${versionId}`, {
    data: {
      type: 'appStoreVersions',
      id: versionId,
      attributes: { releaseType: appleReleaseType },
      relationships: versionRelationships,
    },
  });

  return versionId;
}

function pickAppleReleaseType(releaseType: AppReleaseType): string {
  switch (releaseType) {
    case 'manual':
      return 'MANUAL';
    case 'afterApproval':
      return 'AFTER_APPROVAL';
  }
}
