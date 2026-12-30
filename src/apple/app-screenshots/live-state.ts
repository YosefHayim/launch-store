import { resolve } from 'node:path';

import {
  findIncludedResource,
  pickAttribute,
  pickRelationshipId,
  pickResources,
  pickSingleResource,
  type AppleResource,
} from '#src/apple/connection/documents';
import type { AppleRequestClient } from '#src/apple/connection/client';
import { getFileHash } from '#src/store-sync/store-images';
import type { AppleUploadAccess } from '#src/store-sync/store-surface';
import { pickFields, pickString } from '#src/unknown-fields';
import { type AppleScreenshots, SCREENSHOTS_PER_GROUP } from '#src/apple/app-screenshots/settings';

export const IMAGE_CATEGORY = 'APP_SCREENSHOTS_AND_PREVIEWS';

export const PLACEMENT_TYPE = 'APP_SCREENSHOT';

const IMAGE_POLL_ATTEMPTS = 60;

const IMAGE_POLL_INTERVAL_MILLISECONDS = 5000;

/** @see https://developer.apple.com/documentation/appstoreconnectapi/appassetlibraryimage/attributes-data.dictionary */
const READY_IMAGE_STATES = [
  'COMPLETE',
  'PREPARE_FOR_SUBMISSION',
  'READY_FOR_REVIEW',
  'WAITING_FOR_REVIEW',
  'IN_REVIEW',
  'ACCEPTED',
  'APPROVED',
];

const UPLOADED_IMAGE_STATES = ['UPLOAD_COMPLETE', ...READY_IMAGE_STATES];

const FAILED_IMAGE_STATES = ['FAILED', 'REJECTED', 'ARCHIVED'];

export interface PlannedScreenshotGroup {
  locale: string;
  placementGroup: string;
  filePaths: string[];
  imageHashes: string[];
}

export interface PlacedScreenshot {
  placementId: string;
  imageId: string;
  /** The image's reference name, which is its sha256 hash when launch uploaded it. */
  imageName: string;
}

/** What uploading to the app's asset library needs. */
export interface AssetLibraryUpload {
  client: AppleRequestClient;
  assetLibraryId: string;
  appleUploads: AppleUploadAccess;
}

export function listPlannedScreenshotGroups(
  projectPath: string,
  screenshots: AppleScreenshots,
): Promise<PlannedScreenshotGroup[]> {
  const plannedGroups = Object.entries(screenshots).flatMap(function listLocaleGroups([
    locale,
    filesByGroup,
  ]) {
    return Object.entries(filesByGroup).map(async function hashPlannedGroup([
      placementGroup,
      configuredPaths,
    ]) {
      const filePaths = configuredPaths.map(function resolveFromProject(configuredPath) {
        return resolve(projectPath, configuredPath);
      });
      const imageHashes = await Promise.all(filePaths.map(getFileHash));

      return { locale, placementGroup, filePaths, imageHashes };
    });
  });

  return Promise.all(plannedGroups);
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-appstoreversionlocalizations-_id_-placements */
export async function listPlacedScreenshots(
  client: AppleRequestClient,
  localizationId: string,
  placementGroup: string,
): Promise<PlacedScreenshot[]> {
  const placementsDocument = await client.request(
    'GET',
    `/appStoreVersionLocalizations/${localizationId}/placements?filter[placementType]=${PLACEMENT_TYPE}&filter[placementGroup]=${encodeURIComponent(placementGroup)}&include=image&fields[appAssetLibraryImages]=referenceName&sort=placementGroupPosition&limit=${String(SCREENSHOTS_PER_GROUP)}`,
  );
  const placementList: unknown = placementsDocument.data;

  if (!Array.isArray(placementList)) {
    return [];
  }

  return placementList.flatMap(function pickPlacedScreenshot(candidate: unknown) {
    const placementFields = pickFields(candidate);
    const placementId = pickString(placementFields ?? {}, 'id');
    const imageId = pickRelationshipId(placementFields ?? {}, 'image');
    const hasNoPlacement = placementId == null || imageId == null;

    if (hasNoPlacement) {
      return [];
    }

    const image = findIncludedResource(placementsDocument, 'appAssetLibraryImages', imageId);
    const imageAttributes = pickFields(image?.['attributes']);
    const referenceName = pickString(imageAttributes ?? {}, 'referenceName');
    let imageName = `image ${imageId}`;

    if (referenceName != null) {
      imageName = referenceName;
    }

    return [{ placementId, imageId, imageName }];
  });
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-assetlibrary */
export async function getAssetLibraryId(
  client: AppleRequestClient,
  appId: string,
): Promise<string> {
  const assetLibraryDocument = await client.request('GET', `/apps/${appId}/assetLibrary`);
  const assetLibrary = pickSingleResource(assetLibraryDocument);

  if (assetLibrary == null) {
    throw new Error('App Store Connect returned no asset library for this app.');
  }

  return assetLibrary.id;
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-appassetlibraries-_id_-images */
export async function findLibraryImage(
  assetLibraryUpload: AssetLibraryUpload,
  imageHash: string,
): Promise<AppleResource | null> {
  const imagesDocument = await assetLibraryUpload.client.request(
    'GET',
    `/appAssetLibraries/${assetLibraryUpload.assetLibraryId}/images?filter[referenceName]=${imageHash}&filter[category]=${IMAGE_CATEGORY}&fields[appAssetLibraryImages]=referenceName,state&limit=10`,
  );
  const usableImage = pickResources(imagesDocument).find(function isUploadedImage(libraryImage) {
    return UPLOADED_IMAGE_STATES.includes(pickAttribute(libraryImage, 'state') ?? '');
  });

  return usableImage ?? null;
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-appassetlibraryimages-_id_ */
export async function waitForReadyImage(
  assetLibraryUpload: AssetLibraryUpload,
  libraryImage: AppleResource,
): Promise<void> {
  let imageStatus = pickAttribute(libraryImage, 'state') ?? '';
  let pollCount = 0;

  while (isStillProcessing(imageStatus) && pollCount < IMAGE_POLL_ATTEMPTS) {
    // Each poll needs the previous state; parallel polling would not make sense.
    // biome-ignore lint/performance/noAwaitInLoops: polling is intentionally sequential.
    await assetLibraryUpload.appleUploads.waitBeforeNextPoll(IMAGE_POLL_INTERVAL_MILLISECONDS);

    const imageDocument = await assetLibraryUpload.client.request(
      'GET',
      `/appAssetLibraryImages/${libraryImage.id}?fields[appAssetLibraryImages]=state`,
    );

    imageStatus = pickAttribute(pickSingleResource(imageDocument), 'state') ?? '';
    pollCount += 1;
  }

  if (FAILED_IMAGE_STATES.includes(imageStatus)) {
    throw new Error(
      `App Store Connect could not process screenshot ${libraryImage.id} (${imageStatus}).`,
    );
  }

  if (isStillProcessing(imageStatus)) {
    throw new Error(
      `Timed out waiting for App Store Connect to process screenshot ${libraryImage.id}.`,
    );
  }
}

function isStillProcessing(imageStatus: string): boolean {
  const finishedStates = [...READY_IMAGE_STATES, ...FAILED_IMAGE_STATES];

  return !finishedStates.includes(imageStatus);
}
