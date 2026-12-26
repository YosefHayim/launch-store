// The default App Clip experience that launch keeps in line with ios.appClip in launch.config.ts.
// Apple creates the App Clip when a build that contains it is uploaded. launch sets the card's
// action and its subtitle per locale on the default experience of the version being released,
// and creates that experience when the version has none. It changes them only while the version
// is being prepared or was rejected. launch never deletes anything, and the header image,
// advanced experiences, and the App Clip review details stay in App Store Connect.

import { findApp } from '#src/apple/apps';
import { findEditableVersion } from '#src/apple/app-versions';
import { pickAttribute } from '#src/apple/documents';
import type { LaunchSettings } from '#src/settings/launch-settings';
import type { StoreAccess, StoreSurface, SurfacePlan } from '#src/store-sync/store-surface';
import { isAllowedChoice } from '#src/unknown-fields';
import { findAppClip, getLiveAppClipExperience } from '#src/apple/app-clips/live-state';
import { listAppClipChanges, type AppClipWrite } from '#src/apple/app-clips/changes';
import { saveAppClipExperience } from '#src/apple/app-clips/save';

/**
 * The version states in which the App Clip card can still change.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/appstoreversionstate
 */
const EDITABLE_VERSION_STATES = [
  'PREPARE_FOR_SUBMISSION',
  'DEVELOPER_REJECTED',
  'REJECTED',
  'METADATA_REJECTED',
  'INVALID_BINARY',
] as const;

export const appleAppClipSurface: StoreSurface = {
  name: 'App Clip',
  store: 'apple',
  planChanges: planAppleAppClip,
};

async function planAppleAppClip(
  settings: LaunchSettings,
  storeAccess: StoreAccess,
): Promise<SurfacePlan | null> {
  const iosApp = settings.ios;
  const plannedAppClip = iosApp?.appClip;
  const hasNoPlannedAppClip = iosApp == null || plannedAppClip == null;

  if (hasNoPlannedAppClip) {
    return null;
  }

  const client = await storeAccess.getAppleClient();
  const app = await findApp(client, iosApp.bundleId);
  const [appClip, editableVersion] = await Promise.all([
    findAppClip(client, app.id),
    findEditableVersion(client, app.id, iosApp.version),
  ]);

  if (editableVersion == null) {
    throw new Error(
      `App Store Connect has no version ${iosApp.version} to attach the App Clip card to. Create the version in App Store Connect or run launch submit, then run sync again.`,
    );
  }

  const liveExperience = await getLiveAppClipExperience(client, editableVersion.id);
  const changes = listAppClipChanges(plannedAppClip, liveExperience);
  const hasChanges = changes.length > 0;
  const versionStatus = pickAttribute(editableVersion, 'appStoreState');
  const isLockedVersion = hasChanges && !isAllowedChoice(versionStatus, EDITABLE_VERSION_STATES);

  if (isLockedVersion) {
    throw new Error(
      `The App Clip card can change only while the version is being prepared or was rejected; version ${String(pickAttribute(editableVersion, 'versionString'))} is ${String(versionStatus)}. Create a new version, then run sync again.`,
    );
  }

  const appClipWrite: AppClipWrite = {
    appClipId: appClip.id,
    versionId: editableVersion.id,
    plannedAppClip,
    liveExperience,
  };

  async function applyChanges(): Promise<void> {
    await saveAppClipExperience(client, appClipWrite);
  }

  return {
    surface: appleAppClipSurface.name,
    store: appleAppClipSurface.store,
    changes,
    manualBlockers: [],
    applyChanges,
  };
}
