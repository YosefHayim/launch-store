// App Store screenshots that launch keeps in line with launch.config.ts: per locale
// and placement group, the ordered screenshots of the version being prepared. Each
// image goes to the app's asset library once, named by its sha256 hash, and is then
// placed on the version localization.

import { stat } from 'node:fs/promises';
import { basename, resolve } from 'node:path';

import {
  findIncludedResource,
  pickAttribute,
  pickCreatedResource,
  pickRelationshipId,
  pickResources,
  pickSingleResource,
  type AppleReleaseClient,
  type AppleResource,
} from '#src/apple/client';
import { listVersionLocalizations } from '#src/apple/store-listing';
import {
  getAppInfoSnapshot,
  getVersionIdToEdit,
  listVersionChanges,
  listVersionEditBlockers,
} from '#src/apple/submission-details';
import { pickUploadOperations, putUploadParts } from '#src/apple/upload';
import type { LaunchSettings } from '#src/settings/launch-settings';
import {
  getImageFileHash,
  listImageGroupChanges,
  parseImageFilesByLanguage,
  type ImageFilesByLanguage,
} from '#src/store-sync/store-images';
import type {
  AppleUploadAccess,
  StoreAccess,
  StoreChange,
  StoreSurface,
  SurfacePlan,
} from '#src/store-sync/store-surface';
import { pickFields, pickString } from '#src/unknown-fields';

/** @see https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications */
const SCREENSHOTS_PER_GROUP = 10;

const IMAGE_CATEGORY = 'APP_SCREENSHOTS_AND_PREVIEWS';
const PLACEMENT_TYPE = 'APP_SCREENSHOT';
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

/** Keyed by App Store locale, then by placement group, such as APP_IPHONE_67. */
export type AppleScreenshots = ImageFilesByLanguage;

interface PlannedScreenshotGroup {
  locale: string;
  placementGroup: string;
  filePaths: string[];
  imageHashes: string[];
}

interface PlacedScreenshot {
  placementId: string;
  /** The image's reference name, which is its sha256 hash when launch uploaded it. */
  imageName: string;
}

/** What uploading to the app's asset library needs. */
interface AssetLibraryUpload {
  client: AppleReleaseClient;
  assetLibraryId: string;
  appleUploads: AppleUploadAccess;
}

export function parseAppleScreenshots(candidate: unknown): AppleScreenshots | null {
  return parseImageFilesByLanguage(candidate, {
    label: 'ios.screenshots',
    imageLimitsByGroup: null,
    defaultImageLimit: SCREENSHOTS_PER_GROUP,
  });
}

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
  const hasNoIosApp = iosApp == null;

  if (hasNoIosApp) {
    return null;
  }

  const screenshots = iosApp.screenshots;
  const hasNoScreenshots = screenshots == null;

  if (hasNoScreenshots) {
    return null;
  }

  const client = await storeAccess.getAppleClient();
  const appleApp = await client.findApp(iosApp.bundleId);
  const [appInfo, editableVersion, plannedGroups] = await Promise.all([
    getAppInfoSnapshot(client, appleApp.id),
    client.findEditableVersion(appleApp.id, iosApp.version),
    listPlannedScreenshotGroups(settings.projectPath, screenshots),
  ]);
  let editableVersionId: string | null = null;
  const hasEditableVersion = editableVersion != null;

  if (hasEditableVersion) {
    editableVersionId = editableVersion.id;
  }

  const versionLocalizations = await listVersionLocalizations(client, editableVersionId);
  const screenshotChanges = await listScreenshotChanges(
    client,
    plannedGroups,
    versionLocalizations,
  );
  const versionChanges = listVersionChanges(editableVersion, iosApp.version);
  const changes = [...versionChanges, ...screenshotChanges];
  const manualBlockers = listVersionEditBlockers(
    editableVersion,
    appInfo,
    iosApp.version,
    changes.length > 0,
  );

  async function applyChanges(): Promise<void> {
    const versionId = await getVersionIdToEdit(client, appleApp.id, editableVersion, settings);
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
      const localizationId = await getLocalizationIdToEdit(
        client,
        editableLocalizations,
        plannedGroup.locale,
        versionId,
      );
      const placedScreenshots = await listPlacedScreenshots(
        client,
        localizationId,
        plannedGroup.placementGroup,
      );
      const groupChanges = listPlacementGroupChanges(plannedGroup, placedScreenshots);
      const hasNoGroupChanges = groupChanges.length == 0;

      if (hasNoGroupChanges) {
        continue;
      }

      const imageIds = await uploadGroupImages(assetLibraryUpload, plannedGroup, imageIdsByHash);

      await replacePlacements(client, localizationId, plannedGroup.placementGroup, {
        placedScreenshots,
        imageIds,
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

function listPlannedScreenshotGroups(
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
      const imageHashes = await Promise.all(filePaths.map(getImageFileHash));

      return { locale, placementGroup, filePaths, imageHashes };
    });
  });

  return Promise.all(plannedGroups);
}

async function listScreenshotChanges(
  client: AppleReleaseClient,
  plannedGroups: readonly PlannedScreenshotGroup[],
  versionLocalizations: Map<string, AppleResource>,
): Promise<StoreChange[]> {
  const groupChanges = await Promise.all(
    plannedGroups.map(async function listGroupChanges(plannedGroup) {
      const localization = versionLocalizations.get(plannedGroup.locale);
      let placedScreenshots: PlacedScreenshot[] = [];
      const hasLocalization = localization != null;

      if (hasLocalization) {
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

function listPlacementGroupChanges(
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

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-appstoreversionlocalizations-_id_-placements */
async function listPlacedScreenshots(
  client: AppleReleaseClient,
  localizationId: string,
  placementGroup: string,
): Promise<PlacedScreenshot[]> {
  const placementsDocument = await client.request(
    'GET',
    `/appStoreVersionLocalizations/${localizationId}/placements?filter[placementType]=${PLACEMENT_TYPE}&filter[placementGroup]=${encodeURIComponent(placementGroup)}&include=image&fields[appAssetLibraryImages]=referenceName&sort=placementGroupPosition&limit=${String(SCREENSHOTS_PER_GROUP)}`,
  );
  const placementList: unknown = placementsDocument.data;
  const hasPlacementList = Array.isArray(placementList);

  if (!hasPlacementList) {
    return [];
  }

  return placementList.flatMap(function pickPlacedScreenshot(candidate: unknown) {
    const placementFields = pickFields(candidate);
    const placementId = pickString(placementFields ?? {}, 'id');
    const hasNoPlacement = placementFields == null || placementId == null;

    if (hasNoPlacement) {
      return [];
    }

    const imageId = pickRelationshipId(placementFields, 'image');
    const image = findIncludedResource(placementsDocument, 'appAssetLibraryImages', imageId);
    const imageAttributes = pickFields(image?.['attributes']);
    const referenceName = pickString(imageAttributes ?? {}, 'referenceName');
    let imageName = `image ${String(imageId)}`;
    const hasReferenceName = referenceName != null;

    if (hasReferenceName) {
      imageName = referenceName;
    }

    return [{ placementId, imageName }];
  });
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-appstoreversionlocalizations */
async function getLocalizationIdToEdit(
  client: AppleReleaseClient,
  editableLocalizations: Map<string, AppleResource>,
  locale: string,
  versionId: string,
): Promise<string> {
  const localization = editableLocalizations.get(locale);
  const hasLocalization = localization != null;

  if (hasLocalization) {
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

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-assetlibrary */
async function getAssetLibraryId(client: AppleReleaseClient, appId: string): Promise<string> {
  const assetLibraryDocument = await client.request('GET', `/apps/${appId}/assetLibrary`);
  const assetLibrary = pickSingleResource(assetLibraryDocument);
  const hasNoAssetLibrary = assetLibrary == null;

  if (hasNoAssetLibrary) {
    throw new Error('App Store Connect returned no asset library for this app.');
  }

  return assetLibrary.id;
}

/** Returns the library image id for each planned file, in order. */
async function uploadGroupImages(
  assetLibraryUpload: AssetLibraryUpload,
  plannedGroup: PlannedScreenshotGroup,
  imageIdsByHash: Map<string, string>,
): Promise<string[]> {
  const imageIds: string[] = [];

  for (const [position, imageHash] of plannedGroup.imageHashes.entries()) {
    const knownImageId = imageIdsByHash.get(imageHash);
    const hasKnownImage = knownImageId != null;

    if (hasKnownImage) {
      imageIds.push(knownImageId);

      continue;
    }

    const filePath = plannedGroup.filePaths[position];
    const hasNoFilePath = filePath == null;

    if (hasNoFilePath) {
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
  const hasLibraryImage = libraryImage != null;

  if (hasLibraryImage) {
    await waitForReadyImage(assetLibraryUpload, libraryImage);

    return libraryImage.id;
  }

  const uploadedImage = await uploadLibraryImage(assetLibraryUpload, filePath, imageHash);

  await waitForReadyImage(assetLibraryUpload, uploadedImage);

  return uploadedImage.id;
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-appassetlibraries-_id_-images */
async function findLibraryImage(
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
  const hasNoUploadParts = operations.length == 0;

  if (hasNoUploadParts) {
    throw new Error(
      `App Store Connect reserved ${basename(filePath)} but returned no upload parts.`,
    );
  }

  await putUploadParts(operations, filePath, fileSize, assetLibraryUpload.appleUploads.uploadFetch);
  await client.request('PATCH', `/appAssetLibraryImages/${reservedImage.id}`, {
    data: {
      type: 'appAssetLibraryImages',
      id: reservedImage.id,
      attributes: { uploaded: true },
    },
  });

  return reservedImage;
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-appassetlibraryimages-_id_ */
async function waitForReadyImage(
  assetLibraryUpload: AssetLibraryUpload,
  libraryImage: AppleResource,
): Promise<void> {
  let imageState = pickAttribute(libraryImage, 'state');

  for (let attempt = 0; attempt < IMAGE_POLL_ATTEMPTS; attempt += 1) {
    const isImageReady = READY_IMAGE_STATES.includes(imageState ?? '');

    if (isImageReady) {
      return;
    }

    const hasImageFailed = FAILED_IMAGE_STATES.includes(imageState ?? '');

    if (hasImageFailed) {
      throw new Error(
        `App Store Connect could not process screenshot ${libraryImage.id} (${String(imageState)}).`,
      );
    }

    // Each poll needs the previous state; parallel polling would not make sense.
    // biome-ignore lint/performance/noAwaitInLoops: polling is intentionally sequential.
    await assetLibraryUpload.appleUploads.waitBeforeNextPoll(IMAGE_POLL_INTERVAL_MILLISECONDS);

    const imageDocument = await assetLibraryUpload.client.request(
      'GET',
      `/appAssetLibraryImages/${libraryImage.id}?fields[appAssetLibraryImages]=state`,
    );

    imageState = pickAttribute(pickSingleResource(imageDocument), 'state');
  }

  throw new Error(
    `Timed out waiting for App Store Connect to process screenshot ${libraryImage.id}.`,
  );
}

/**
 * @see https://developer.apple.com/documentation/appstoreconnectapi/delete-v1-appassetlibraryplacements-_id_
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-appassetlibraryplacements
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-appassetlibraryplacementorderingrequests
 */
async function replacePlacements(
  client: AppleReleaseClient,
  localizationId: string,
  placementGroup: string,
  placementSwap: { placedScreenshots: readonly PlacedScreenshot[]; imageIds: readonly string[] },
): Promise<void> {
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

  const hasNoPlacements = placementIds.length == 0;

  if (hasNoPlacements) {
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
