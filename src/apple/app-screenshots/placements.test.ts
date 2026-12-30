import assert from 'node:assert/strict';
import test from 'node:test';

import { waitForReadyImage } from '#src/apple/app-screenshots/live-state';
import { replacePlacements } from '#src/apple/app-screenshots/save';
import type { AppleRequestClient } from '#src/apple/connection/client';
import { requireFields } from '#src/unknown-fields';

const SCREENSHOT_LIMIT = 10;

interface LivePlacement {
  placementId: string;
  imageId: string;
  imageName: string;
}

interface FakeScreenshotGroup {
  client: AppleRequestClient;
  livePlacements: LivePlacement[];
  listLiveImages(): string[];
  fewestImages(): number;
}

function createLivePlacements(imageIds: string[]): LivePlacement[] {
  return imageIds.map(function createPlacement(imageId) {
    return { placementId: `placement-${imageId}`, imageId, imageName: imageId };
  });
}

/** The id a sent document links to under one relationship. */
function pickLinkedImageId(document: unknown): string {
  const placement = requireFields(requireFields(document, 'document')['data'], 'placement');
  const relationships = requireFields(placement['relationships'], 'relationships');
  const image = requireFields(relationships['image'], 'image');

  return String(requireFields(image['data'], 'image data')['id']);
}

function listOrderedPlacementIds(document: unknown): string[] {
  const ordering = requireFields(requireFields(document, 'document')['data'], 'ordering');
  const relationships = requireFields(ordering['relationships'], 'relationships');
  const orderedPlacements = requireFields(relationships['orderedPlacements'], 'placements')['data'];

  assert.ok(Array.isArray(orderedPlacements));

  return orderedPlacements.map(function pickPlacementId(placement) {
    return String(requireFields(placement, 'placement')['id']);
  });
}

/** One screenshot group that holds at most ten images, the way Apple does, and refuses some images. */
function createScreenshotGroup(
  liveImageIds: string[],
  refusedImageIds: string[],
): FakeScreenshotGroup {
  const livePlacements = createLivePlacements(liveImageIds);
  let placements = [...livePlacements];
  let fewestImageCount = placements.length;
  let createdCount = 0;
  const client: AppleRequestClient = {
    async request(method, path, document) {
      if (method == 'DELETE') {
        placements = placements.filter(function isOtherPlacement(placement) {
          return !path.endsWith(`/${placement.placementId}`);
        });
        fewestImageCount = Math.min(fewestImageCount, placements.length);

        return {};
      }

      if (path == '/appAssetLibraryPlacementOrderingRequests') {
        const placementIds = listOrderedPlacementIds(document);

        assert.equal(placementIds.length, placements.length);
        placements.sort(function compareOrder(first, second) {
          return placementIds.indexOf(first.placementId) - placementIds.indexOf(second.placementId);
        });

        return {};
      }

      const imageId = pickLinkedImageId(document);

      if (refusedImageIds.includes(imageId)) {
        throw new Error(`Apple refused ${imageId}.`);
      }

      assert.ok(placements.length < SCREENSHOT_LIMIT, 'The group is full.');
      createdCount += 1;

      const placementId = `created-${String(createdCount)}`;

      placements.push({ placementId, imageId, imageName: imageId });

      return { data: { id: placementId } };
    },
  };

  return {
    client,
    livePlacements,
    listLiveImages() {
      return placements.map(function pickImageId(placement) {
        return placement.imageId;
      });
    },
    fewestImages() {
      return fewestImageCount;
    },
  };
}

function createImageIds(prefix: string, imageCount: number): string[] {
  return Array.from({ length: imageCount }, function nameImage(_, position) {
    return `${prefix}-${String(position + 1)}`;
  });
}

async function replaceImages(
  screenshotGroup: FakeScreenshotGroup,
  imageIds: string[],
): Promise<void> {
  await replacePlacements({
    client: screenshotGroup.client,
    localizationId: 'loc-en',
    placementGroup: 'APP_IPHONE_67',
    placementSwap: { placedScreenshots: screenshotGroup.livePlacements, imageIds },
  });
}

test('new screenshots are placed before the old ones go, so the page is never empty', async function replaceWithRoom(): Promise<void> {
  const screenshotGroup = createScreenshotGroup(['old-1', 'old-2'], []);

  await replaceImages(screenshotGroup, ['new-1', 'new-2']);

  assert.deepEqual(screenshotGroup.listLiveImages(), ['new-1', 'new-2']);
  assert.equal(screenshotGroup.fewestImages(), 2);
});

test('a refused screenshot leaves the old screenshots on the page', async function refuseWithRoom(): Promise<void> {
  const screenshotGroup = createScreenshotGroup(['old-1', 'old-2'], ['new-2']);

  await assert.rejects(replaceImages(screenshotGroup, ['new-1', 'new-2']), {
    message: 'Apple refused new-2.',
  });

  assert.deepEqual(screenshotGroup.listLiveImages(), ['old-1', 'old-2']);
});

test('ten new screenshots replace ten old ones without passing the limit of ten', async function replaceFullGroup(): Promise<void> {
  const screenshotGroup = createScreenshotGroup(createImageIds('old', 10), []);

  await replaceImages(screenshotGroup, createImageIds('new', 10));

  assert.deepEqual(screenshotGroup.listLiveImages(), createImageIds('new', 10));
});

test('a refused screenshot in a full group puts the old screenshots back in their order', async function refuseInFullGroup(): Promise<void> {
  const screenshotGroup = createScreenshotGroup(createImageIds('old', 10), ['new-3']);

  await assert.rejects(replaceImages(screenshotGroup, createImageIds('new', 10)), {
    message: 'Apple refused new-3.',
  });

  assert.deepEqual(screenshotGroup.listLiveImages(), createImageIds('old', 10));
});

test('a full group is replaced one screenshot at a time, so the page is never empty', async function replaceOneByOne(): Promise<void> {
  const screenshotGroup = createScreenshotGroup(createImageIds('old', 10), []);

  await replaceImages(screenshotGroup, createImageIds('new', 10));

  assert.equal(screenshotGroup.fewestImages(), 9);
});

test('a removal that Apple refuses in a full group leaves the old screenshots as they were', async function refuseRemoval(): Promise<void> {
  const screenshotGroup = createScreenshotGroup(createImageIds('old', 10), []);
  const sendRequest = screenshotGroup.client.request;

  screenshotGroup.client.request = async function refuseSecondRemoval(method, path, document) {
    if (path.endsWith('/placement-old-2')) {
      throw new Error('Apple refused the removal.');
    }

    return sendRequest(method, path, document);
  };

  await assert.rejects(replaceImages(screenshotGroup, createImageIds('new', 10)), {
    message: 'Apple refused the removal.',
  });

  assert.deepEqual(screenshotGroup.listLiveImages(), createImageIds('old', 10));
});

test('old screenshots that cannot be put back are named in the error', async function failToRestore(): Promise<void> {
  const screenshotGroup = createScreenshotGroup(createImageIds('old', 10), ['new-4', 'old-4']);

  await assert.rejects(replaceImages(screenshotGroup, createImageIds('new', 10)), {
    message:
      'Placing the new screenshots in APP_IPHONE_67 failed, and so did putting the old ones back. Check this group in App Store Connect, then run launch sync again. Reason: Apple refused new-4.',
  });
});

test('a screenshot that stays on the page keeps its place in the new order', async function reorderImages(): Promise<void> {
  const screenshotGroup = createScreenshotGroup(['first', 'second'], []);

  await replaceImages(screenshotGroup, ['second', 'new', 'first']);

  assert.deepEqual(screenshotGroup.listLiveImages(), ['second', 'new', 'first']);
});

test('an empty list takes every screenshot off the page', async function removeImages(): Promise<void> {
  const screenshotGroup = createScreenshotGroup(['old-1', 'old-2'], []);

  await replaceImages(screenshotGroup, []);

  assert.deepEqual(screenshotGroup.listLiveImages(), []);
});

/** Waits for an image that has the given state only on the last of the 60 checks. */
async function waitForLastCheck(lastState: string): Promise<void> {
  let checkCount = 0;

  await waitForReadyImage(
    {
      client: {
        async request() {
          checkCount += 1;

          if (checkCount == 60) {
            return { data: { id: 'image-1', attributes: { state: lastState } } };
          }

          return { data: { id: 'image-1', attributes: { state: 'UPLOAD_COMPLETE' } } };
        },
      },
      assetLibraryId: 'library-1',
      appleUploads: { uploadFetch: fetch, async waitBeforeNextPoll() {} },
    },
    { id: 'image-1', attributes: { state: 'AWAITING_UPLOAD' } },
  );
}

test('an image that is ready on the last check is used', async function readyOnLastCheck(): Promise<void> {
  await waitForLastCheck('COMPLETE');
});

test('an image that failed on the last check is reported as failed, not as late', async function failedOnLastCheck(): Promise<void> {
  await assert.rejects(waitForLastCheck('FAILED'), {
    message: 'App Store Connect could not process screenshot image-1 (FAILED).',
  });
});

test('an image that is still processing after the last check stops the sync', async function lateImage(): Promise<void> {
  await assert.rejects(waitForLastCheck('UPLOAD_COMPLETE'), {
    message: 'Timed out waiting for App Store Connect to process screenshot image-1.',
  });
});
