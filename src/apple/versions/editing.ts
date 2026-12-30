// What every area of an App Store version needs before launch changes it: the version to edit,
// the plan line when launch has to create it, and the reasons why it cannot change now.

import { EDITABLE_APP_VERSION_STATES, ensureVersion } from '#src/apple/app-versions';
import type { AppleRequestClient } from '#src/apple/client';
import { type AppleResource, pickAttribute } from '#src/apple/documents';
import type { AppInfoSnapshot } from '#src/apple/versions/app-info';
import type { ManualBlocker } from '#src/preflight/manual-blockers';
import type { LaunchSettings } from '#src/settings/launch-settings';
import type { StoreChange } from '#src/store-sync/store-surface';
import { isAllowedChoice } from '#src/unknown-fields';

/** The plan line for a version that launch creates. Every area of that version lists it. */
export const NEW_VERSION_FIELD = 'appStoreVersion';

/** The plan line for the version, when launch has to create it. */
export function listNewVersionChanges(
  editableVersion: AppleResource | null,
  version: string,
): StoreChange[] {
  if (editableVersion == null) {
    return [{ field: NEW_VERSION_FIELD, live: null, planned: version }];
  }

  return [];
}

interface ListVersionEditBlockersOptions {
  editableVersion: AppleResource | null;
  appInfo: Pick<AppInfoSnapshot, 'isEditable'>;
  version: string;
  hasChanges: boolean;
}

export function listVersionEditBlockers({
  editableVersion,
  appInfo,
  version,
  hasChanges,
}: ListVersionEditBlockersOptions): ManualBlocker[] {
  const hasNoVersion = editableVersion == null;

  // ensureVersion creates the version and a new editable app info.
  if (hasNoVersion || !hasChanges) {
    return [];
  }

  const liveVersion = pickAttribute(editableVersion, 'versionString');

  if (liveVersion != version) {
    return [
      {
        code: 'APPLE_VERSION_MISMATCH',
        store: 'apple',
        label: 'Another version is open for editing',
        detail: `App Store Connect has version ${String(liveVersion)} open, but launch.config.ts declares ${version}. Rename or remove the open version, then run launch sync again.`,
        url: 'https://appstoreconnect.apple.com/apps',
        source:
          'https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-appstoreversions-_id_',
      },
    ];
  }

  const versionStatus = pickAttribute(editableVersion, 'appStoreState');
  const isVersionEditable = isAllowedChoice(versionStatus, EDITABLE_APP_VERSION_STATES);

  if (!isVersionEditable || !appInfo.isEditable) {
    return [
      {
        code: 'APPLE_VERSION_LOCKED',
        store: 'apple',
        label: 'The version is locked',
        detail: `Version ${version} is ${String(versionStatus)}. Store details can change only while the version is being prepared or after a rejection.`,
        url: 'https://appstoreconnect.apple.com/apps',
        source: 'https://developer.apple.com/documentation/appstoreconnectapi/appstoreversionstate',
        leavesOut: 'area',
      },
    ];
  }

  return [];
}

interface GetVersionIdToEditOptions {
  client: AppleRequestClient;
  appId: string;
  editableVersion: AppleResource | null;
  settings: LaunchSettings;
}

export async function getVersionIdToEdit({
  client,
  appId,
  editableVersion,
  settings,
}: GetVersionIdToEditOptions): Promise<string> {
  if (editableVersion != null) {
    return editableVersion.id;
  }

  const iosApp = settings.ios;

  if (iosApp == null) {
    throw new Error('launch.config.ts has no ios app.');
  }

  return ensureVersion({
    client,
    appId,
    versionString: iosApp.version,
    buildId: undefined,
    releaseType: iosApp.releaseType ?? 'afterApproval',
  });
}
