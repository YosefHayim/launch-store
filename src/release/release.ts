// launch release: publish an iOS version that App Review approved and that waits for
// the developer (releaseType 'manual'). Google Play has no API for this step.

import { findApp } from '#src/apple/apps';
import { findEditableVersion } from '#src/apple/versions/app-versions';
import type { AppleRequestClient } from '#src/apple/connection/client';
import { pickAttribute } from '#src/apple/connection/documents';
import type { AppleCredentials } from '#src/apple/connection/token';
import { confirmChange, type ChangeApproval } from '#src/confirm-change';
import { openAppleClient } from '#src/release/sign-in';
import { requireIosApp } from '#src/settings/launch-settings';
import type { IosAppSettings } from '#src/settings/ios-app';
import type { LaunchSettings, Platform } from '#src/settings/launch-settings';

export interface AppRelease {
  platform: Platform;
  released: boolean;
  details: string[];
}

export interface ReleaseDependencies {
  appleCredentials?: AppleCredentials;
  appleClient?: AppleRequestClient;
}

interface ReleaseAppOptions {
  settings: LaunchSettings;
  platform: Platform;
  approval: ChangeApproval;
  dependencies?: ReleaseDependencies | undefined;
}

export async function releaseApp({
  settings,
  platform,
  approval,
  dependencies = {},
}: ReleaseAppOptions): Promise<AppRelease> {
  switch (platform) {
    case 'ios':
      return releaseIos(requireIosApp(settings), approval, dependencies);
    case 'android':
      return describeAndroidRelease();
  }
}

/**
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-appstoreversionreleaserequests
 */
async function releaseIos(
  app: IosAppSettings,
  approval: ChangeApproval,
  dependencies: ReleaseDependencies,
): Promise<AppRelease> {
  const client = await openAppleClient(dependencies);
  const appleApp = await findApp(client, app.bundleId);
  const editableVersion = await findEditableVersion(client, appleApp.id, app.version);

  if (editableVersion == null) {
    throw new Error(
      `App Store Connect has no version ${app.version} waiting for release. Run launch submit first.`,
    );
  }

  const appStoreState = pickAttribute(editableVersion, 'appStoreState');
  const openVersionString = pickAttribute(editableVersion, 'versionString');

  if (openVersionString != app.version) {
    throw new Error(
      `App Store Connect has version ${String(openVersionString)} open (${String(appStoreState)}), but launch.config.ts declares ${app.version}. launch release only publishes the declared version.`,
    );
  }

  if (appStoreState != 'PENDING_DEVELOPER_RELEASE') {
    throw new Error(
      `Version ${app.version} is ${String(appStoreState)}, not waiting for release. launch release only publishes a version that App Review approved with releaseType manual.`,
    );
  }

  await confirmChange(approval, `Release ${app.name} ${app.version} to the App Store now?`);
  await client.request('POST', '/appStoreVersionReleaseRequests', {
    data: {
      type: 'appStoreVersionReleaseRequests',
      relationships: {
        appStoreVersion: { data: { type: 'appStoreVersions', id: editableVersion.id } },
      },
    },
  });

  return {
    platform: 'ios',
    released: true,
    details: [`Version ${app.version}`, 'Released to the App Store after approval'],
  };
}

/**
 * Play publishes a reviewed release on its own unless managed publishing holds it, and
 * the API cannot publish held changes: "The changes won't be published until they've been
 * reviewed and approved and published from the Managed publishing page."
 *
 * @see https://support.google.com/googleplay/android-developer/answer/9859654
 * @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits/commit
 */
function describeAndroidRelease(): AppRelease {
  return {
    platform: 'android',
    released: false,
    details: [
      'Google Play has no API to publish changes that managed publishing holds. Publish them in Play Console > Publishing overview.',
      'Without managed publishing, launch submit already published the release.',
    ],
  };
}
