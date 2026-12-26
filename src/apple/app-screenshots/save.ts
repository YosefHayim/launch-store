import { stat } from 'node:fs/promises';
import { basename } from 'node:path';

import { pickCreatedResource, type AppleResource } from '#src/apple/documents';
import type { AppleReleaseClient } from '#src/apple/client';
import { pickUploadOperations, putUploadParts } from '#src/apple/upload';
import {
  type AssetLibraryUpload,
  type PlannedScreenshotGroup,
  findLibraryImage,
  waitForReadyImage,
  IMAGE_CATEGORY,
  type PlacedScreenshot,
  PLACEMENT_TYPE,
} from '#src/apple/app-screenshots/live-state';

interface GetLocalizationIdToEditOptions {
  client: AppleReleaseClient;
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
  client: AppleReleaseClient;
  localizationId: string;
  placementGroup: string;
  placementSwap: { placedScreenshots: readonly PlacedScreenshot[]; imageIds: readonly string[] };
}

/**
 * @see https://developer.apple.com/documentation/appstoreconnectapi/delete-v1-appassetlibraryplacements-_id_
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-appassetlibraryplacements
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-appassetlibraryplacementorderingrequests
 */
export async function replacePlacements({
  client,
  localizationId,
  placementGroup,
  placementSwap,
}: ReplacePlacementsOptions): Promise<void> {
  const localizationLink = {
    data: { type: 'appStoreVersionLocalizations', id: localizationId },
  };

  for (const placedScreenshot of placementSwap.placedScreenshots) {
    // biome-ignore lint/performance/noAwaitInLoops: placements change one at a time, in order.
    await client.request('DELETE', `/appAssetLibraryPlacements/${placedScreenshot.placementId}`);
  }

  const placementIds: string[] = [];

  for (const imageId of placementSwap.imageIds) {
    // biome-ignore lint/performance/noAwaitInLoops: placements change one at a time, in order.
    const created = await client.request('POST', '/appAssetLibraryPlacements', {
      data: {
        type: 'appAssetLibraryPlacements',
        attributes: { placementType: PLACEMENT_TYPE, placementGroup },
        relationships: {
          image: { data: { type: 'appAssetLibraryImages', id: imageId } },
          appStoreVersionLocalization: localizationLink,
        },
      },
    });

    placementIds.push(pickCreatedResource(created).id);
  }

  if (placementIds.length == 0) {
    return;
  }

  await client.request('POST', '/appAssetLibraryPlacementOrderingRequests', {
    data: {
      type: 'appAssetLibraryPlacementOrderingRequests',
      attributes: { placementGroup },
      relationships: {
        orderedPlacements: {
          data: placementIds.map(function linkPlacement(placementId) {
            return { type: 'appAssetLibraryPlacements', id: placementId };
          }),
        },
        appStoreVersionLocalization: localizationLink,
      },
    },
  });
}
