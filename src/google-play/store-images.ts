// Google Play store images that launch keeps in line with launch.config.ts: per
// language and image type, the ordered images of the store listing.

import { createReadStream } from 'node:fs';
import { extname, resolve } from 'node:path';

import type { androidpublisher_v3 } from '@googleapis/androidpublisher';

import {
  createAndroidPublisher,
  requireEditId,
  type PlayEditClient,
} from '#src/google-play/client';
import type { LaunchSettings } from '#src/settings/launch-settings';
import {
  getFileHash,
  listImageGroupChanges,
  parseImageFilesByLanguage,
  type ImageFilesByLanguage,
} from '#src/store-sync/store-images';
import type {
  StoreAccess,
  StoreChange,
  StoreSurface,
  SurfacePlan,
} from '#src/store-sync/store-surface';

/** @see https://developers.google.com/android-publisher/api-ref/rest/v3/AppImageType */
const PLAY_IMAGE_LIMITS = new Map<string, number>([
  ['phoneScreenshots', 8],
  ['sevenInchScreenshots', 8],
  ['tenInchScreenshots', 8],
  ['tvScreenshots', 8],
  ['wearScreenshots', 8],
  ['icon', 1],
  ['featureGraphic', 1],
  ['tvBanner', 1],
]);

/** Keyed by Play language, then by image type, such as phoneScreenshots. */
export type PlayStoreImages = ImageFilesByLanguage;

type StoreImage = androidpublisher_v3.Schema$Image;

/** Which image list of the listing a call reads or changes. */
interface ImageListLookup {
  packageName: string;
  editId: string;
  language: string;
  imageType: string;
}

interface PlannedImageGroup {
  language: string;
  imageType: string;
  imageFiles: { filePath: string; mimeType: string }[];
  imageHashes: string[];
}

export interface PlayStoreImagesClient {
  edits: Pick<PlayEditClient['edits'], 'insert' | 'validate' | 'commit'> & {
    images: {
      /** @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits.images/list */
      list(imageListLookup: ImageListLookup): Promise<{ data: { images?: StoreImage[] } }>;

      /** @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits.images/deleteall */
      deleteall(imageListLookup: ImageListLookup): Promise<unknown>;

      /** @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits.images/upload */
      upload(
        imageUpload: ImageListLookup & {
          media: { mimeType: string; body: NodeJS.ReadableStream };
        },
      ): Promise<unknown>;
    };
  };
}

export function parsePlayStoreImages(candidate: unknown): PlayStoreImages | null {
  return parseImageFilesByLanguage(candidate, {
    label: 'android.images',
    imageLimitsByGroup: PLAY_IMAGE_LIMITS,
    defaultImageLimit: 0,
  });
}

export function createPlayStoreImagesClient(serviceAccountKey: string): PlayStoreImagesClient {
  const client = createAndroidPublisher(serviceAccountKey);

  // Adapt overloaded SDK methods to the one call shape this CLI uses.
  return {
    edits: {
      async insert(appPackage) {
        return client.edits.insert(appPackage);
      },
      async validate(editToValidate) {
        await client.edits.validate(editToValidate);
      },
      async commit(editCommit) {
        await client.edits.commit(editCommit);
      },
      images: {
        async list(imageListLookup) {
          const imagesReply = await client.edits.images.list(imageListLookup);
          const images = imagesReply.data.images;

          if (images == null) {
            return { data: {} };
          }

          return { data: { images } };
        },
        async deleteall(imageListLookup) {
          await client.edits.images.deleteall(imageListLookup);
        },
        async upload(imageUpload) {
          await client.edits.images.upload(imageUpload);
        },
      },
    },
  };
}

export const playStoreImagesSurface: StoreSurface = {
  name: 'storeImages',
  store: 'google',
  planChanges: planPlayStoreImages,
};

async function planPlayStoreImages(
  settings: LaunchSettings,
  storeAccess: StoreAccess,
): Promise<SurfacePlan | null> {
  const androidApp = settings.android;

  if (androidApp == null) {
    return null;
  }

  const storeImages = androidApp.images;

  if (storeImages == null) {
    return null;
  }

  const packageName = androidApp.packageName;
  const [client, plannedGroups] = await Promise.all([
    storeAccess.getPlayStoreImagesClient(packageName),
    listPlannedImageGroups(settings.projectPath, storeImages),
  ]);
  // A read-only edit: it is never committed and Play discards it.
  const readOnlyEdit = await client.edits.insert({ packageName });
  const readOnlyEditId = requireEditId(readOnlyEdit);
  const groupChanges = await Promise.all(
    plannedGroups.map(function listPlannedGroupChanges(plannedGroup) {
      return listImageTypeChanges(client, { packageName, editId: readOnlyEditId }, plannedGroup);
    }),
  );
  const changes = groupChanges.flat();

  async function applyChanges(): Promise<void> {
    const edit = await client.edits.insert({ packageName });
    const editId = requireEditId(edit);

    for (const plannedGroup of plannedGroups) {
      const imageListLookup: ImageListLookup = {
        packageName,
        editId,
        language: plannedGroup.language,
        imageType: plannedGroup.imageType,
      };
      // biome-ignore lint/performance/noAwaitInLoops: one edit takes image changes in order.
      const imageTypeChanges = await listImageTypeChanges(
        client,
        { packageName, editId },
        plannedGroup,
      );

      if (imageTypeChanges.length == 0) {
        continue;
      }

      await client.edits.images.deleteall(imageListLookup);

      for (const { filePath, mimeType } of plannedGroup.imageFiles) {
        // biome-ignore lint/performance/noAwaitInLoops: Play keeps images in upload order.
        await client.edits.images.upload({
          ...imageListLookup,
          media: { mimeType, body: createReadStream(filePath) },
        });
      }
    }

    await client.edits.validate({ packageName, editId });
    await client.edits.commit({
      packageName,
      editId,
      changesInReviewBehavior: 'ERROR_IF_IN_REVIEW',
    });
  }

  return {
    surface: playStoreImagesSurface.name,
    store: 'google',
    changes,
    manualBlockers: [],
    applyChanges,
  };
}

function listPlannedImageGroups(
  projectPath: string,
  storeImages: PlayStoreImages,
): Promise<PlannedImageGroup[]> {
  const plannedGroups = Object.entries(storeImages).flatMap(function listLanguageGroups([
    language,
    filesByImageType,
  ]) {
    return Object.entries(filesByImageType).map(async function hashPlannedGroup([
      imageType,
      configuredPaths,
    ]) {
      const filePaths = configuredPaths.map(function resolveFromProject(configuredPath) {
        return resolve(projectPath, configuredPath);
      });
      // Checked while planning, so a wrong file stops before the user approves.
      const imageFiles = filePaths.map(function checkImageFile(filePath) {
        return { filePath, mimeType: pickImageMimeType(filePath) };
      });
      const imageHashes = await Promise.all(filePaths.map(getFileHash));

      return { language, imageType, imageFiles, imageHashes };
    });
  });

  return Promise.all(plannedGroups);
}

async function listImageTypeChanges(
  client: PlayStoreImagesClient,
  appEdit: { packageName: string; editId: string },
  plannedGroup: PlannedImageGroup,
): Promise<StoreChange[]> {
  const imagesReply = await client.edits.images.list({
    packageName: appEdit.packageName,
    editId: appEdit.editId,
    language: plannedGroup.language,
    imageType: plannedGroup.imageType,
  });
  const liveImageHashes = (imagesReply.data.images ?? []).map(
    function pickImageHash(storeImage, position) {
      return storeImage.sha256 ?? storeImage.id ?? `image ${String(position)}`;
    },
  );

  return listImageGroupChanges(
    `${plannedGroup.language}.${plannedGroup.imageType}`,
    liveImageHashes,
    plannedGroup.imageHashes,
  );
}

/** @see https://support.google.com/googleplay/android-developer/answer/9866151 */
function pickImageMimeType(filePath: string): string {
  const extension = extname(filePath).toLowerCase();

  switch (extension) {
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    default:
      throw new Error(`Google Play accepts PNG or JPEG images, not ${filePath}.`);
  }
}
