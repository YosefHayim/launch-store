import type { AppleRequestClient } from '#src/apple/connection/client';
import type { AppleResource } from '#src/apple/connection/documents';
import { listImageGroupChanges } from '#src/store-sync/store-images';
import type { StoreChange } from '#src/store-sync/store-surface';
import {
  type PlannedScreenshotGroup,
  type PlacedScreenshot,
  listPlacedScreenshots,
} from '#src/apple/app-screenshots/live-state';

export async function listScreenshotChanges(
  client: AppleRequestClient,
  plannedGroups: readonly PlannedScreenshotGroup[],
  versionLocalizations: Map<string, AppleResource>,
): Promise<StoreChange[]> {
  const groupChanges = await Promise.all(
    plannedGroups.map(async function listGroupChanges(plannedGroup) {
      const localization = versionLocalizations.get(plannedGroup.locale);
      let placedScreenshots: PlacedScreenshot[] = [];

      if (localization != null) {
        placedScreenshots = await listPlacedScreenshots(
          client,
          localization.id,
          plannedGroup.placementGroup,
        );
      }

      return listPlacementGroupChanges(plannedGroup, placedScreenshots);
    }),
  );

  return groupChanges.flat();
}

export function listPlacementGroupChanges(
  plannedGroup: PlannedScreenshotGroup,
  placedScreenshots: readonly PlacedScreenshot[],
): StoreChange[] {
  const liveImageNames = placedScreenshots.map(function pickImageName(placedScreenshot) {
    return placedScreenshot.imageName;
  });

  return listImageGroupChanges(
    `${plannedGroup.locale}.${plannedGroup.placementGroup}`,
    liveImageNames,
    plannedGroup.imageHashes,
  );
}
