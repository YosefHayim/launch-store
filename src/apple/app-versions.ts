// The App Store versions of an app, such as 1.2.0, that a build is attached to for review.

import type { AppleRequestClient } from '#src/apple/client';
import {
  type AppleResource,
  pickAttribute,
  pickCreatedResource,
  pickResources,
} from '#src/apple/documents';
import type { AppReleaseType } from '#src/settings/ios-app';

/**
 * The version with this version string, or the one Apple still lets us edit.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-appstoreversions
 */
export async function findEditableVersion(
  client: AppleRequestClient,
  appId: string,
  versionString: string,
): Promise<AppleResource | null> {
  // The app-scoped route is the documented way to list versions for one app.
  const path = `/apps/${appId}/appStoreVersions?limit=50&fields[appStoreVersions]=versionString,appStoreState`;
  const versionsDocument = await client.request('GET', path);
  const versions = pickResources(versionsDocument);

  const matchingVersion = versions.find(function hasVersionString(version) {
    return pickAttribute(version, 'versionString') == versionString;
  });

  if (matchingVersion != null) {
    return matchingVersion;
  }

  const versionInPreparation = versions.find(function isInPreparation(version) {
    return pickAttribute(version, 'appStoreState') == 'PREPARE_FOR_SUBMISSION';
  });

  return versionInPreparation ?? null;
}

interface EnsureVersionOptions {
  client: AppleRequestClient;
  appId: string;
  versionString: string;
  buildId?: string | undefined;
  releaseType?: AppReleaseType | undefined;
}

/**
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
