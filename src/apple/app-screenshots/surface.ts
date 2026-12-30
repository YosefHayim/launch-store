// App Store screenshots that launch keeps in line with launch.config.ts: per locale
// and placement group, the ordered screenshots of the version being prepared. Each
// image goes to the app's asset library once, named by its sha256 hash, and is then
// placed on the version localization.

import { findApp } from '#src/apple/apps';
import { findEditableVersion } from '#src/apple/app-versions';
import { listVersionLocalizations } from '#src/apple/store-listing/live-state';
import { getAppInfoSnapshot, getVersionIdToEdit } from '#src/apple/submission-details/live-state';
import {
  listNewVersionChanges,
  listVersionEditBlockers,
} from '#src/apple/submission-details/changes';
import type { LaunchSettings } from '#src/settings/launch-settings';
import type { StoreAccess, StoreSurface, SurfacePlan } from '#src/store-sync/store-surface';
import {
  listPlannedScreenshotGroups,
  type AssetLibraryUpload,
  getAssetLibraryId,
  listPlacedScreenshots,
} from '#src/apple/app-screenshots/live-state';
import {
  listScreenshotChanges,
  listPlacementGroupChanges,
} from '#src/apple/app-screenshots/changes';
import {
  getLocalizationIdToEdit,
  uploadGroupImages,
  replacePlacements,
} from '#src/apple/app-screenshots/save';

export const appleScreenshotsSurface: StoreSurface = {
  name: 'screenshots',
  store: 'apple',
  planChanges: planAppleScreenshots,
};

async function planAppleScreenshots(
  settings: LaunchSettings,
  storeAccess: StoreAccess,
): Promise<SurfacePlan | null> {
  const iosApp = settings.ios;

  if (iosApp == null) {
    return null;
  }

  const screenshots = iosApp.screenshots;

  if (screenshots == null) {
    return null;
  }

  const client = await storeAccess.getAppleClient();
  const appleApp = await findApp(client, iosApp.bundleId);
  const [appInfo, editableVersion, plannedGroups] = await Promise.all([
    getAppInfoSnapshot(client, appleApp.id),
    findEditableVersion(client, appleApp.id, iosApp.version),
    listPlannedScreenshotGroups(settings.projectPath, screenshots),
  ]);
  let editableVersionId: string | null = null;

  if (editableVersion != null) {
    editableVersionId = editableVersion.id;
  }

  const versionLocalizations = await listVersionLocalizations(client, editableVersionId);
  const screenshotChanges = await listScreenshotChanges(
    client,
    plannedGroups,
    versionLocalizations,
  );
  const versionChanges = listNewVersionChanges(editableVersion, iosApp.version);
  const changes = [...versionChanges, ...screenshotChanges];
  const manualBlockers = listVersionEditBlockers({
    editableVersion,
    appInfo,
    version: iosApp.version,
    hasChanges: changes.length > 0,
  });

  async function applyChanges(): Promise<void> {
    const versionId = await getVersionIdToEdit({
      client,
      appId: appleApp.id,
      editableVersion,
      settings,
    });
    // A new version copies the localizations of the version before it.
    const editableLocalizations = await listVersionLocalizations(client, versionId);
    const assetLibraryUpload: AssetLibraryUpload = {
      client,
      assetLibraryId: await getAssetLibraryId(client, appleApp.id),
      appleUploads: storeAccess.appleUploads,
    };
    const imageIdsByHash = new Map<string, string>();

    for (const plannedGroup of plannedGroups) {
      // biome-ignore lint/performance/noAwaitInLoops: App Store Connect changes one placement group at a time, in order.
      const localizationId = await getLocalizationIdToEdit({
        client,
        editableLocalizations,
        locale: plannedGroup.locale,
        versionId,
      });
      const placedScreenshots = await listPlacedScreenshots(
        client,
        localizationId,
        plannedGroup.placementGroup,
      );
      const groupChanges = listPlacementGroupChanges(plannedGroup, placedScreenshots);

      if (groupChanges.length == 0) {
        continue;
      }

      const imageIds = await uploadGroupImages(assetLibraryUpload, plannedGroup, imageIdsByHash);

      await replacePlacements({
        client,
        localizationId,
        placementGroup: plannedGroup.placementGroup,
        placementSwap: {
          placedScreenshots,
          imageIds,
        },
      });
    }
  }

  return {
    surface: appleScreenshotsSurface.name,
    store: 'apple',
    changes,
    manualBlockers,
    applyChanges,
  };
}
