import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  parsePlayStoreImages,
  playStoreImagesSurface,
  type PlayStoreImagesClient,
} from '#src/google-play/play-store-images';
import type { LaunchSettings } from '#src/settings/launch-settings';
import { createFakeStoreAccess } from '#src/store-sync/store-access.fake';
import { getShortFileHash } from '#src/store-sync/store-images';

interface FakePlayStore {
  client: PlayStoreImagesClient;
  calls: string[];
}

const ICON_IMAGE = 'icon image';
const FIRST_SCREENSHOT = 'first screenshot';
const SECOND_SCREENSHOT = 'second screenshot';

function getImageHash(imageBytes: string): string {
  return createHash('sha256').update(imageBytes).digest('hex');
}

async function createImageProject(fileNames: Record<string, string>): Promise<string> {
  const projectPath = await mkdtemp(join(tmpdir(), 'launch-play-images-'));

  for (const [fileName, imageBytes] of Object.entries(fileNames)) {
    // biome-ignore lint/performance/noAwaitInLoops: a test writes a few small files.
    await writeFile(join(projectPath, fileName), imageBytes);
  }

  return projectPath;
}

function createImageSettings(projectPath: string, screenshotFiles: string[]): LaunchSettings {
  return {
    name: 'Demo',
    projectPath,
    android: {
      name: 'Demo',
      packageName: 'com.demo.app',
      version: '1.0.0',
      versionCode: 1,
      track: 'production',
      projectPath: '.',
      images: { 'en-US': { icon: ['icon.png'], phoneScreenshots: screenshotFiles } },
    },
  };
}

function createFakePlayStore(): FakePlayStore {
  const calls: string[] = [];
  let editCount = 0;
  const client: PlayStoreImagesClient = {
    edits: {
      async insert() {
        editCount += 1;
        calls.push(`insert edit-${String(editCount)}`);

        return { data: { id: `edit-${String(editCount)}` } };
      },
      async validate({ editId }) {
        calls.push(`validate ${editId}`);
      },
      async commit({ editId, changesInReviewBehavior }) {
        calls.push(`commit ${editId} ${String(changesInReviewBehavior)}`);
      },
      images: {
        async list({ editId, imageType }) {
          calls.push(`list ${editId} ${imageType}`);

          const isIconList = imageType == 'icon';

          if (isIconList) {
            return { data: { images: [{ id: 'icon-1', sha256: getImageHash(ICON_IMAGE) }] } };
          }

          return { data: { images: [{ id: 'shot-1', sha256: getImageHash(FIRST_SCREENSHOT) }] } };
        },
        async deleteall({ editId, imageType }) {
          calls.push(`deleteall ${editId} ${imageType}`);
        },
        async upload({ editId, imageType, media }) {
          const imageChunks: Buffer[] = [];

          for await (const imageChunk of media.body) {
            imageChunks.push(Buffer.from(imageChunk));
          }

          const uploadedImage = Buffer.concat(imageChunks).toString('utf8');

          calls.push(`upload ${editId} ${imageType} ${media.mimeType} ${uploadedImage}`);
        },
      },
    },
  };

  return { client, calls };
}

test('play store images plan compares each image type by hash without committing', async function planPlayStoreImages(t): Promise<void> {
  const projectPath = await createImageProject({
    'icon.png': ICON_IMAGE,
    'first.png': FIRST_SCREENSHOT,
    'second.jpg': SECOND_SCREENSHOT,
  });

  t.after(function deleteImageProject() {
    return rm(projectPath, { recursive: true, force: true });
  });

  const playStore = createFakePlayStore();
  const surfacePlan = await playStoreImagesSurface.planChanges(
    createImageSettings(projectPath, ['first.png', 'second.jpg']),
    createFakeStoreAccess({ playStoreImagesClient: playStore.client }),
  );

  assert.ok(surfacePlan != null);
  assert.deepEqual(surfacePlan.changes, [
    {
      field: 'en-US.phoneScreenshots',
      live: getShortFileHash(getImageHash(FIRST_SCREENSHOT)),
      planned: `${getShortFileHash(getImageHash(FIRST_SCREENSHOT))}, ${getShortFileHash(getImageHash(SECOND_SCREENSHOT))}`,
    },
  ]);
  assert.deepEqual(playStore.calls, [
    'insert edit-1',
    'list edit-1 icon',
    'list edit-1 phoneScreenshots',
  ]);
});

test('play store images apply replaces each changed image type in one committed edit', async function applyPlayStoreImages(t): Promise<void> {
  const projectPath = await createImageProject({
    'icon.png': ICON_IMAGE,
    'first.png': FIRST_SCREENSHOT,
    'second.jpg': SECOND_SCREENSHOT,
  });

  t.after(function deleteImageProject() {
    return rm(projectPath, { recursive: true, force: true });
  });

  const playStore = createFakePlayStore();
  const surfacePlan = await playStoreImagesSurface.planChanges(
    createImageSettings(projectPath, ['first.png', 'second.jpg']),
    createFakeStoreAccess({ playStoreImagesClient: playStore.client }),
  );

  assert.ok(surfacePlan != null);
  await surfacePlan.applyChanges();

  assert.deepEqual(playStore.calls.slice(3), [
    'insert edit-2',
    'list edit-2 icon',
    'list edit-2 phoneScreenshots',
    'deleteall edit-2 phoneScreenshots',
    `upload edit-2 phoneScreenshots image/png ${FIRST_SCREENSHOT}`,
    `upload edit-2 phoneScreenshots image/jpeg ${SECOND_SCREENSHOT}`,
    'validate edit-2',
    'commit edit-2 ERROR_IF_IN_REVIEW',
  ]);
});

test('play store images apply rejects a file that is not PNG or JPEG', async function rejectGifImage(t): Promise<void> {
  const projectPath = await createImageProject({ 'icon.png': ICON_IMAGE, 'moving.gif': 'gif' });

  t.after(function deleteImageProject() {
    return rm(projectPath, { recursive: true, force: true });
  });

  const playStore = createFakePlayStore();
  const surfacePlan = await playStoreImagesSurface.planChanges(
    createImageSettings(projectPath, ['moving.gif']),
    createFakeStoreAccess({ playStoreImagesClient: playStore.client }),
  );

  assert.ok(surfacePlan != null);
  await assert.rejects(surfacePlan.applyChanges(), {
    message: `Google Play accepts PNG or JPEG images, not ${join(projectPath, 'moving.gif')}.`,
  });
  assert.ok(!playStore.calls.includes('commit edit-2 ERROR_IF_IN_REVIEW'));
});

test('play store image settings allow only known image types', function parsePlayImageSettings(): void {
  assert.equal(parsePlayStoreImages(null), null);
  assert.throws(
    function parseUnknownImageType() {
      parsePlayStoreImages({ 'en-US': { banner: ['banner.png'] } });
    },
    {
      message:
        'android.images.en-US.banner is not a known image group. Use one of: phoneScreenshots, sevenInchScreenshots, tenInchScreenshots, tvScreenshots, wearScreenshots, icon, featureGraphic, tvBanner.',
    },
  );
});
