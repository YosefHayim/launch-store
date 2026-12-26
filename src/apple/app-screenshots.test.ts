import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { appleScreenshotsSurface } from '#src/apple/app-screenshots/surface';
import { parseAppleScreenshots } from '#src/apple/app-screenshots/settings';
import type { AppleDocument } from '#src/apple/documents';
import type { AppleReleaseClient } from '#src/apple/client';
import type { LaunchSettings } from '#src/settings/launch-settings';
import { createFakeStoreAccess } from '#src/store-sync/store-access.fake';
import { getShortFileHash } from '#src/store-sync/store-images';

interface SentRequest {
  method: string;
  path: string;
  document: unknown;
}

interface FakeAppleStore {
  client: AppleReleaseClient;
  sentRequests: SentRequest[];
}

interface ScreenshotProject {
  projectPath: string;
  firstHash: string;
  secondHash: string;
}

const FIRST_SCREENSHOT = 'first screenshot';
const SECOND_SCREENSHOT = 'second screenshot';

function getScreenshotHash(screenshotBytes: string): string {
  return createHash('sha256').update(screenshotBytes).digest('hex');
}

async function createScreenshotProject(): Promise<ScreenshotProject> {
  const projectPath = await mkdtemp(join(tmpdir(), 'launch-screenshots-'));

  await writeFile(join(projectPath, 'first.png'), FIRST_SCREENSHOT);
  await writeFile(join(projectPath, 'second.png'), SECOND_SCREENSHOT);

  return {
    projectPath,
    firstHash: getScreenshotHash(FIRST_SCREENSHOT),
    secondHash: getScreenshotHash(SECOND_SCREENSHOT),
  };
}

function createScreenshotSettings(projectPath: string): LaunchSettings {
  return {
    name: 'Demo',
    projectPath,
    ios: {
      name: 'Demo',
      bundleId: 'com.demo.app',
      version: '1.0.0',
      buildNumber: 1,
      scheme: 'Demo',
      projectPath: '.',
      screenshots: { 'en-US': { APP_IPHONE_67: ['first.png', 'second.png'] } },
    },
  };
}

function createFakeAppleStore(firstHash: string): FakeAppleStore {
  const sentRequests: SentRequest[] = [];
  let createdPlacementCount = 0;

  async function request(method: string, path: string, document?: unknown): Promise<AppleDocument> {
    const isRead = method == 'GET';

    if (!isRead) {
      sentRequests.push({ method, path, document });
    }

    const isAppInfoList = isRead && path.startsWith('/apps/app-1/appInfos');

    if (isAppInfoList) {
      return {
        data: [{ type: 'appInfos', id: 'info-1', attributes: { state: 'PREPARE_FOR_SUBMISSION' } }],
      };
    }

    const isLocalizationList =
      isRead && path.startsWith('/appStoreVersions/version-1/appStoreVersionLocalizations');

    if (isLocalizationList) {
      return {
        data: [
          { type: 'appStoreVersionLocalizations', id: 'loc-en', attributes: { locale: 'en-US' } },
        ],
      };
    }

    const isPlacementList =
      isRead && path.startsWith('/appStoreVersionLocalizations/loc-en/placements');

    if (isPlacementList) {
      return {
        data: [
          {
            type: 'appAssetLibraryPlacements',
            id: 'placement-old',
            relationships: { image: { data: { type: 'appAssetLibraryImages', id: 'image-old' } } },
          },
        ],
        included: [
          {
            type: 'appAssetLibraryImages',
            id: 'image-old',
            attributes: { referenceName: 'old.png' },
          },
        ],
      };
    }

    const isAssetLibraryLookup = isRead && path == '/apps/app-1/assetLibrary';

    if (isAssetLibraryLookup) {
      return { data: { type: 'appAssetLibraries', id: 'library-1' } };
    }

    const isFirstImageLookup =
      isRead &&
      path.startsWith(`/appAssetLibraries/library-1/images?filter[referenceName]=${firstHash}`);

    if (isFirstImageLookup) {
      return {
        data: [
          { type: 'appAssetLibraryImages', id: 'image-first', attributes: { state: 'COMPLETE' } },
        ],
      };
    }

    const isImageLookup = isRead && path.startsWith('/appAssetLibraries/library-1/images');

    if (isImageLookup) {
      return { data: [] };
    }

    const isImagePoll = isRead && path.startsWith('/appAssetLibraryImages/image-second');

    if (isImagePoll) {
      return {
        data: {
          type: 'appAssetLibraryImages',
          id: 'image-second',
          attributes: { state: 'COMPLETE' },
        },
      };
    }

    const isImageReservation = method == 'POST' && path == '/appAssetLibraryImages';

    if (isImageReservation) {
      return {
        data: {
          type: 'appAssetLibraryImages',
          id: 'image-second',
          attributes: {
            state: 'AWAITING_UPLOAD',
            uploadOperations: [
              { url: 'https://upload.example/second', method: 'PUT', offset: 0, length: 0 },
            ],
          },
        },
      };
    }

    const isPlacementCreation = method == 'POST' && path == '/appAssetLibraryPlacements';

    if (isPlacementCreation) {
      createdPlacementCount += 1;

      return {
        data: {
          type: 'appAssetLibraryPlacements',
          id: `placement-${String(createdPlacementCount)}`,
        },
      };
    }

    if (!isRead) {
      return { data: [] };
    }

    throw new Error(`App Store Connect GET ${path} failed (404).`);
  }

  const client: AppleReleaseClient = {
    async findApp() {
      return { id: 'app-1', attributes: {} };
    },
    request,
    async findBuild() {
      return null;
    },
    async getPhasedRelease() {
      return null;
    },
    async createPhasedRelease() {
      throw new Error('screenshots must not create a phased release.');
    },
    async updatePhasedRelease() {
      throw new Error('screenshots must not change a phased release.');
    },
    async getStoreStatus() {
      throw new Error('screenshots must not read the store status.');
    },
    async ensureVersion() {
      throw new Error('screenshots must edit the version that already exists.');
    },
    async submitForReview() {
      throw new Error('screenshots must not submit for review.');
    },
    async findOrCreateBundleId() {
      throw new Error('screenshots must not touch bundle ids.');
    },
    async createCertificate() {
      throw new Error('screenshots must not create certificates.');
    },
    async createProfile() {
      throw new Error('screenshots must not create profiles.');
    },
    async findEditableVersion() {
      return {
        id: 'version-1',
        attributes: { versionString: '1.0.0', appStoreState: 'PREPARE_FOR_SUBMISSION' },
      };
    },
  };

  return { client, sentRequests };
}

test('apple screenshots plan compares each placement group by file hash', async function planAppleScreenshots(t): Promise<void> {
  const screenshotProject = await createScreenshotProject();

  t.after(function deleteScreenshotProject() {
    return rm(screenshotProject.projectPath, { recursive: true, force: true });
  });

  const appleStore = createFakeAppleStore(screenshotProject.firstHash);
  const surfacePlan = await appleScreenshotsSurface.planChanges(
    createScreenshotSettings(screenshotProject.projectPath),
    createFakeStoreAccess({ appleClient: appleStore.client }),
  );

  assert.ok(surfacePlan != null);
  assert.deepEqual(surfacePlan.manualBlockers, []);
  assert.deepEqual(surfacePlan.changes, [
    {
      field: 'en-US.APP_IPHONE_67',
      live: 'old.png',
      planned: `${getShortFileHash(screenshotProject.firstHash)}, ${getShortFileHash(screenshotProject.secondHash)}`,
    },
  ]);
  assert.deepEqual(appleStore.sentRequests, []);
});

test('apple screenshots apply reuses library images, uploads new ones and orders the placements', async function applyAppleScreenshots(t): Promise<void> {
  const screenshotProject = await createScreenshotProject();

  t.after(function deleteScreenshotProject() {
    return rm(screenshotProject.projectPath, { recursive: true, force: true });
  });

  const appleStore = createFakeAppleStore(screenshotProject.firstHash);
  const uploadedParts: string[] = [];

  async function uploadFetch(
    uploadTarget: Parameters<typeof fetch>[0],
    uploadRequest?: RequestInit,
  ): Promise<Response> {
    const uploadedBytes = Buffer.from(uploadRequest?.body as Uint8Array).toString('utf8');

    uploadedParts.push(`${String(uploadTarget)} ${uploadedBytes}`);

    return new Response(null, { status: 200 });
  }

  const surfacePlan = await appleScreenshotsSurface.planChanges(
    createScreenshotSettings(screenshotProject.projectPath),
    createFakeStoreAccess({ appleClient: appleStore.client, uploadFetch }),
  );

  assert.ok(surfacePlan != null);
  await surfacePlan.applyChanges();

  assert.deepEqual(uploadedParts, [`https://upload.example/second ${SECOND_SCREENSHOT}`]);

  const localizationLink = { data: { type: 'appStoreVersionLocalizations', id: 'loc-en' } };

  assert.deepEqual(appleStore.sentRequests, [
    {
      method: 'POST',
      path: '/appAssetLibraryImages',
      document: {
        data: {
          type: 'appAssetLibraryImages',
          attributes: {
            fileName: 'second.png',
            fileSize: SECOND_SCREENSHOT.length,
            category: 'APP_SCREENSHOTS_AND_PREVIEWS',
            referenceName: screenshotProject.secondHash,
          },
          relationships: {
            assetLibrary: { data: { type: 'appAssetLibraries', id: 'library-1' } },
          },
        },
      },
    },
    {
      method: 'PATCH',
      path: '/appAssetLibraryImages/image-second',
      document: {
        data: { type: 'appAssetLibraryImages', id: 'image-second', attributes: { uploaded: true } },
      },
    },
    { method: 'DELETE', path: '/appAssetLibraryPlacements/placement-old', document: undefined },
    {
      method: 'POST',
      path: '/appAssetLibraryPlacements',
      document: {
        data: {
          type: 'appAssetLibraryPlacements',
          attributes: { placementType: 'APP_SCREENSHOT', placementGroup: 'APP_IPHONE_67' },
          relationships: {
            image: { data: { type: 'appAssetLibraryImages', id: 'image-first' } },
            appStoreVersionLocalization: localizationLink,
          },
        },
      },
    },
    {
      method: 'POST',
      path: '/appAssetLibraryPlacements',
      document: {
        data: {
          type: 'appAssetLibraryPlacements',
          attributes: { placementType: 'APP_SCREENSHOT', placementGroup: 'APP_IPHONE_67' },
          relationships: {
            image: { data: { type: 'appAssetLibraryImages', id: 'image-second' } },
            appStoreVersionLocalization: localizationLink,
          },
        },
      },
    },
    {
      method: 'POST',
      path: '/appAssetLibraryPlacementOrderingRequests',
      document: {
        data: {
          type: 'appAssetLibraryPlacementOrderingRequests',
          attributes: { placementGroup: 'APP_IPHONE_67' },
          relationships: {
            orderedPlacements: {
              data: [
                { type: 'appAssetLibraryPlacements', id: 'placement-1' },
                { type: 'appAssetLibraryPlacements', id: 'placement-2' },
              ],
            },
            appStoreVersionLocalization: localizationLink,
          },
        },
      },
    },
  ]);
});

test('apple screenshot settings allow at most ten images per group', function parseAppleScreenshotSettings(): void {
  assert.equal(parseAppleScreenshots(undefined), null);
  assert.throws(
    function parseLongList() {
      parseAppleScreenshots({
        'en-US': {
          APP_IPHONE_67: Array.from({ length: 11 }, function nameScreenshot(_, position) {
            return `${String(position)}.png`;
          }),
        },
      });
    },
    { message: 'ios.screenshots.en-US.APP_IPHONE_67 allows at most 10 images.' },
  );
});
