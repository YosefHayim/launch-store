import assert from 'node:assert/strict';
import test from 'node:test';

import {
  parsePlayStoreListing,
  playStoreListingSurface,
  type PlayStoreListingClient,
} from '#src/google-play/play-store-listing';
import type { LaunchSettings } from '#src/settings/launch-settings';
import type { StoreAccess } from '#src/store-sync/store-surface';

const listingSettings: LaunchSettings = {
  name: 'Demo',
  projectPath: '.',
  android: {
    name: 'Demo',
    packageName: 'com.demo.app',
    version: '1.0.0',
    versionCode: 1,
    track: 'production',
    projectPath: '.',
    listing: {
      'en-US': { title: 'Demo Puzzle', shortDescription: 'Calm puzzles' },
      'fr-FR': { title: 'Démo', shortDescription: 'Puzzles calmes', fullDescription: 'Un jeu.' },
    },
  },
};

function createFakePlayStore(): { client: PlayStoreListingClient; calls: string[] } {
  const calls: string[] = [];
  let editCount = 0;
  const client: PlayStoreListingClient = {
    edits: {
      async insert() {
        editCount += 1;
        calls.push(`insert edit-${editCount}`);

        return { data: { id: `edit-${editCount}` } };
      },
      async validate({ editId }) {
        calls.push(`validate ${editId}`);
      },
      async commit({ editId, changesInReviewBehavior }) {
        calls.push(`commit ${editId} ${changesInReviewBehavior}`);
      },
      listings: {
        async list({ editId }) {
          calls.push(`list ${editId}`);

          return {
            data: {
              listings: [
                {
                  language: 'en-US',
                  title: 'Demo',
                  shortDescription: 'Calm puzzles',
                  fullDescription: 'A calm puzzle game.',
                },
              ],
            },
          };
        },
        async update({ editId, language, requestBody }) {
          calls.push(`update ${editId} ${language} ${JSON.stringify(requestBody)}`);
        },
      },
    },
  };

  return { client, calls };
}

function createFakeStoreAccess(client: PlayStoreListingClient): StoreAccess {
  return {
    async getAppleClient() {
      throw new Error('Apple is not used in this test.');
    },
    async loadDemoAccountPassword() {
      return null;
    },
    async getPlayStoreListingClient() {
      return client;
    },
  };
}

test('play store listing plan lists the language fields that differ without committing', async function planPlayListingChanges(): Promise<void> {
  const playStore = createFakePlayStore();
  const surfacePlan = await playStoreListingSurface.planChanges(
    listingSettings,
    createFakeStoreAccess(playStore.client),
  );

  assert.ok(surfacePlan != null);
  assert.deepEqual(surfacePlan.changes, [
    { field: 'en-US.title', live: 'Demo', planned: 'Demo Puzzle' },
    { field: 'fr-FR.title', live: null, planned: 'Démo' },
    { field: 'fr-FR.shortDescription', live: null, planned: 'Puzzles calmes' },
    { field: 'fr-FR.fullDescription', live: null, planned: 'Un jeu.' },
  ]);
  assert.deepEqual(playStore.calls, ['insert edit-1', 'list edit-1']);
});

test('play store listing apply updates each changed language in one committed edit', async function applyPlayListingChanges(): Promise<void> {
  const playStore = createFakePlayStore();
  const surfacePlan = await playStoreListingSurface.planChanges(
    listingSettings,
    createFakeStoreAccess(playStore.client),
  );

  assert.ok(surfacePlan != null);
  await surfacePlan.applyChanges();

  assert.deepEqual(playStore.calls.slice(2), [
    'insert edit-2',
    'list edit-2',
    `update edit-2 en-US ${JSON.stringify({
      language: 'en-US',
      title: 'Demo Puzzle',
      shortDescription: 'Calm puzzles',
      fullDescription: 'A calm puzzle game.',
    })}`,
    `update edit-2 fr-FR ${JSON.stringify({
      title: 'Démo',
      shortDescription: 'Puzzles calmes',
      fullDescription: 'Un jeu.',
      language: 'fr-FR',
    })}`,
    'validate edit-2',
    'commit edit-2 ERROR_IF_IN_REVIEW',
  ]);
});

test('play store listing settings reject unknown fields', function parsePlayListingSettings(): void {
  assert.equal(parsePlayStoreListing(null), null);
  assert.throws(
    function parseUnknownField() {
      parsePlayStoreListing({ 'en-US': { subtitle: 'Demo' } });
    },
    {
      message:
        'android.listing.en-US has unknown fields: subtitle. Use title, shortDescription, fullDescription, video.',
    },
  );
});
