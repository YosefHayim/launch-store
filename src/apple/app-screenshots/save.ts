import { stat } from 'node:fs/promises';
import { basename } from 'node:path';

import { pickCreatedResource, type AppleResource } from '#src/apple/connection/documents';
import type { AppleRequestClient } from '#src/apple/connection/client';
import { pickUploadOperations, putUploadParts } from '#src/apple/connection/part-upload';
import {
  type AssetLibraryUpload,
  type PlannedScreenshotGroup,
  findLibraryImage,
  waitForReadyImage,
  IMAGE_CATEGORY,
  type PlacedScreenshot,
  PLACEMENT_TYPE,
} from '#src/apple/app-screenshots/live-state';
import { SCREENSHOTS_PER_GROUP } from '#src/apple/app-screenshots/settings';

interface GetLocalizationIdToEditOptions {
  client: AppleRequestClient;
  editableLocalizations: Map<string, AppleResource>;
  locale: string;
  versionId: string;
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-appstoreversionlocalizations */
export async function getLocalizationIdToEdit({
  client,
  editableLocalizations,
  locale,
  versionId,
}: GetLocalizationIdToEditOptions): Promise<string> {
  const localization = editableLocalizations.get(locale);

  if (localization != null) {
    return localization.id;
  }

  const created = await client.request('POST', '/appStoreVersionLocalizations', {
    data: {
      type: 'appStoreVersionLocalizations',
      attributes: { locale },
      relationships: {
        appStoreVersion: { data: { type: 'appStoreVersions', id: versionId } },
      },
    },
  });
  const createdLocalization = pickCreatedResource(created);

  editableLocalizations.set(locale, createdLocalization);

  return createdLocalization.id;
}

/** Returns the library image id for each planned file, in order. */
export async function uploadGroupImages(
  assetLibraryUpload: AssetLibraryUpload,
  plannedGroup: PlannedScreenshotGroup,
  imageIdsByHash: Map<string, string>,
): Promise<string[]> {
  const imageIds: string[] = [];

  for (const [position, imageHash] of plannedGroup.imageHashes.entries()) {
    const knownImageId = imageIdsByHash.get(imageHash);

    if (knownImageId != null) {
      imageIds.push(knownImageId);

      continue;
    }

    const filePath = plannedGroup.filePaths[position];

    if (filePath == null) {
      throw new Error(
        `No file for screenshot ${String(position)} of ${plannedGroup.placementGroup}.`,
      );
    }

    // biome-ignore lint/performance/noAwaitInLoops: Apple throttles uploads, so images go up one at a time.
    const imageId = await getLibraryImageId(assetLibraryUpload, filePath, imageHash);

    imageIdsByHash.set(imageHash, imageId);
    imageIds.push(imageId);
  }

  return imageIds;
}

/** Reuses an image this app's library already holds; uploads the file otherwise. */
async function getLibraryImageId(
  assetLibraryUpload: AssetLibraryUpload,
  filePath: string,
  imageHash: string,
): Promise<string> {
  const libraryImage = await findLibraryImage(assetLibraryUpload, imageHash);

  if (libraryImage != null) {
    await waitForReadyImage(assetLibraryUpload, libraryImage);

    return libraryImage.id;
  }

  const uploadedImage = await uploadLibraryImage(assetLibraryUpload, filePath, imageHash);

  await waitForReadyImage(assetLibraryUpload, uploadedImage);

  return uploadedImage.id;
}

/**
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-appassetlibraryimages
 * @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-appassetlibraryimages-_id_
 */
async function uploadLibraryImage(
  assetLibraryUpload: AssetLibraryUpload,
  filePath: string,
  imageHash: string,
): Promise<AppleResource> {
  const client = assetLibraryUpload.client;
  const fileSize = (await stat(filePath)).size;
  const reserved = await client.request('POST', '/appAssetLibraryImages', {
    data: {
      type: 'appAssetLibraryImages',
      attributes: {
        fileName: basename(filePath),
        fileSize,
        category: IMAGE_CATEGORY,
        referenceName: imageHash,
      },
      relationships: {
        assetLibrary: {
          data: { type: 'appAssetLibraries', id: assetLibraryUpload.assetLibraryId },
        },
      },
    },
  });
  const reservedImage = pickCreatedResource(reserved);
  const operations = pickUploadOperations(reservedImage);

  if (operations.length == 0) {
    throw new Error(
      `App Store Connect reserved ${basename(filePath)} but returned no upload parts.`,
    );
  }

  await putUploadParts({
    operations,
    filePath,
    fileSize,
    fetchImpl: assetLibraryUpload.appleUploads.uploadFetch,
  });
  await client.request('PATCH', `/appAssetLibraryImages/${reservedImage.id}`, {
    data: {
      type: 'appAssetLibraryImages',
      id: reservedImage.id,
      attributes: { uploaded: true },
    },
  });

  return reservedImage;
}

interface ReplacePlacementsOptions {
  client: AppleRequestClient;
  localizationId: string;
  placementGroup: string;
  placementSwap: { placedScreenshots: readonly PlacedScreenshot[]; imageIds: readonly string[] };
}

/** The screenshots of one placement group on one version localization. */
interface ScreenshotGroup {
  client: AppleRequestClient;
  localizationId: string;
  placementGroup: string;
}

/**
 * Places the new screenshots before it removes the old ones, so the page is never empty. In a full
 * group each new one first takes the place of one old one, which comes back if Apple refuses it.
 */
export async function replacePlacements({
  client,
  localizationId,
  placementGroup,
  placementSwap,
}: ReplacePlacementsOptions): Promise<void> {
  const screenshotGroup: ScreenshotGroup = { client, localizationId, placementGroup };
  const { keptPlacements, outdatedPlacements, newImageIds } = splitPlacements(placementSwap);
  const placementCountWithNew = placementSwap.placedScreenshots.length + newImageIds.length;
  const placementsOverLimit = Math.max(0, placementCountWithNew - SCREENSHOTS_PER_GROUP);
  const placementsInTheWay = outdatedPlacements.slice(0, placementsOverLimit);
  const removedAtTheEnd = outdatedPlacements.slice(placementsOverLimit);
  const removedForRoom: PlacedScreenshot[] = [];
  const newPlacements: PlacedScreenshot[] = [];

  try {
    for (const [position, imageId] of newImageIds.entries()) {
      const placementInTheWay = placementsInTheWay[position];

      if (placementInTheWay != null) {
        // biome-ignore lint/performance/noAwaitInLoops: placements change one at a time, in order.
        await deletePlacements(client, [placementInTheWay]);
        removedForRoom.push(placementInTheWay);
      }

      newPlacements.push(await createPlacement(screenshotGroup, imageId));
    }
  } catch (error) {
    await restorePlacements(screenshotGroup, placementSwap.placedScreenshots, {
      newPlacements,
      removedForRoom,
      failure: error,
    });

    throw error;
  }

  await deletePlacements(client, removedAtTheEnd);
  await orderPlacements(
    screenshotGroup,
    [...keptPlacements, ...newPlacements],
    placementSwap.imageIds,
  );
}

interface SplitPlacements {
  keptPlacements: PlacedScreenshot[];
  outdatedPlacements: PlacedScreenshot[];
  newImageIds: string[];
}

/** A screenshot that is already on the page keeps its placement; only the others change. */
function splitPlacements({
  placedScreenshots,
  imageIds,
}: ReplacePlacementsOptions['placementSwap']): SplitPlacements {
  const outdatedPlacements = [...placedScreenshots];
  const keptPlacements: PlacedScreenshot[] = [];
  const newImageIds: string[] = [];

  for (const imageId of imageIds) {
    const livePlacement = outdatedPlacements.find(function showsImage(placement) {
      return placement.imageId == imageId;
    });

    if (livePlacement == null) {
      newImageIds.push(imageId);
    } else {
      keptPlacements.push(livePlacement);
      outdatedPlacements.splice(outdatedPlacements.indexOf(livePlacement), 1);
    }
  }

  return { keptPlacements, outdatedPlacements, newImageIds };
}

interface FailedReplacement {
  newPlacements: PlacedScreenshot[];
  removedForRoom: PlacedScreenshot[];
  failure: unknown;
}

/** Takes the new screenshots off again and puts back the ones that made room, in their old order. */
async function restorePlacements(
  screenshotGroup: ScreenshotGroup,
  oldPlacements: readonly PlacedScreenshot[],
  { newPlacements, removedForRoom, failure }: FailedReplacement,
): Promise<void> {
  try {
    await deletePlacements(screenshotGroup.client, newPlacements);

    const livePlacements = oldPlacements.filter(function wasNotRemoved(placement) {
      return !removedForRoom.includes(placement);
    });

    if (removedForRoom.length == 0) {
      return;
    }

    for (const removedPlacement of removedForRoom) {
      // biome-ignore lint/performance/noAwaitInLoops: placements change one at a time, in order.
      livePlacements.push(await createPlacement(screenshotGroup, removedPlacement.imageId));
    }

    const oldImageIds = oldPlacements.map(function pickImageId(placement) {
      return placement.imageId;
    });

    await orderPlacements(screenshotGroup, livePlacements, oldImageIds);
  } catch {
    let reason = String(failure);

    if (failure instanceof Error) {
      reason = failure.message;
    }

    throw new Error(
      `Placing the new screenshots in ${screenshotGroup.placementGroup} failed, and so did putting the old ones back. Check this group in App Store Connect, then run launch sync again. Reason: ${reason}`,
      { cause: failure },
    );
  }
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/delete-v1-appassetlibraryplacements-_id_ */
async function deletePlacements(
  client: AppleRequestClient,
  placements: readonly PlacedScreenshot[],
): Promise<void> {
  for (const placement of placements) {
    // biome-ignore lint/performance/noAwaitInLoops: placements change one at a time, in order.
    await client.request('DELETE', `/appAssetLibraryPlacements/${placement.placementId}`);
  }
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-appassetlibraryplacements */
async function createPlacement(
  { client, localizationId, placementGroup }: ScreenshotGroup,
  imageId: string,
): Promise<PlacedScreenshot> {
  const created = await client.request('POST', '/appAssetLibraryPlacements', {
    data: {
      type: 'appAssetLibraryPlacements',
      attributes: { placementType: PLACEMENT_TYPE, placementGroup },
      relationships: {
        image: { data: { type: 'appAssetLibraryImages', id: imageId } },
        appStoreVersionLocalization: {
          data: { type: 'appStoreVersionLocalizations', id: localizationId },
        },
      },
    },
  });

  return { placementId: pickCreatedResource(created).id, imageId, imageName: imageId };
}

/**
 * Shows the placements in the order of the given images.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-appassetlibraryplacementorderingrequests
 */
async function orderPlacements(
  { client, localizationId, placementGroup }: ScreenshotGroup,
  placements: readonly PlacedScreenshot[],
  orderedImageIds: readonly string[],
): Promise<void> {
  if (placements.length == 0) {
    return;
  }

  const orderedPlacements = [...placements].sort(function compareImageOrder(first, second) {
    return orderedImageIds.indexOf(first.imageId) - orderedImageIds.indexOf(second.imageId);
  });

  await client.request('POST', '/appAssetLibraryPlacementOrderingRequests', {
    data: {
      type: 'appAssetLibraryPlacementOrderingRequests',
      attributes: { placementGroup },
      relationships: {
        orderedPlacements: {
          data: orderedPlacements.map(function linkPlacement(placement) {
            return { type: 'appAssetLibraryPlacements', id: placement.placementId };
          }),
        },
        appStoreVersionLocalization: {
          data: { type: 'appStoreVersionLocalizations', id: localizationId },
        },
      },
    },
  });
}
