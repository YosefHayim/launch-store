import assert from 'node:assert/strict';
import test from 'node:test';

import {
  parsePlayTesters,
  playTestersSurface,
  type PlayTestersClient,
} from '#src/google-play/testers';
import type { LaunchSettings } from '#src/settings/launch-settings';
import { createFakeStoreAccess } from '#src/store-sync/store-access.fake';

const testersSettings: LaunchSettings = {
  name: 'Demo',
  projectPath: '.',
  android: {
    name: 'Demo',
    packageName: 'com.demo.app',
    version: '1.0.0',
    versionCode: 1,
    track: 'production',
    projectPath: '.',
    testers: {
      internal: ['team@googlegroups.com', 'qa@googlegroups.com'],
      alpha: ['friends@googlegroups.com'],
    },
  },
};

const liveGroupsByTrack: Record<string, string[]> = {
  internal: ['qa@googlegroups.com', 'team@googlegroups.com'],
};

function createFakePlayStore(): { client: PlayTestersClient; calls: string[] } {
  const calls: string[] = [];
  let editCount = 0;
  const client: PlayTestersClient = {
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
      testers: {
        async get({ editId, track }) {
          calls.push(`get ${editId} ${track}`);

          return { data: { googleGroups: liveGroupsByTrack[track] ?? null } };
        },
        async update({ editId, track, requestBody: sentTesters }) {
          calls.push(`update ${editId} ${track} ${JSON.stringify(sentTesters.googleGroups)}`);
        },
      },
    },
  };

  return { client, calls };
}

test('play testers plan lists only the tracks whose groups differ without committing', async function planPlayTesters(): Promise<void> {
  const playStore = createFakePlayStore();
  const surfacePlan = await playTestersSurface.planChanges(
    testersSettings,
    createFakeStoreAccess({ playTestersClient: playStore.client }),
  );

  assert.ok(surfacePlan != null);
  assert.deepEqual(surfacePlan.changes, [
    { field: 'alpha', live: null, planned: 'friends@googlegroups.com' },
  ]);
  assert.deepEqual(playStore.calls, ['insert edit-1', 'get edit-1 internal', 'get edit-1 alpha']);
});

test('play testers apply updates the changed tracks in one committed edit', async function applyPlayTesters(): Promise<void> {
  const playStore = createFakePlayStore();
  const surfacePlan = await playTestersSurface.planChanges(
    testersSettings,
    createFakeStoreAccess({ playTestersClient: playStore.client }),
  );

  assert.ok(surfacePlan != null);
  await surfacePlan.applyChanges();

  assert.deepEqual(playStore.calls.slice(3), [
    'insert edit-2',
    'update edit-2 alpha ["friends@googlegroups.com"]',
    'validate edit-2',
    'commit edit-2 ERROR_IF_IN_REVIEW',
  ]);
});

test('an empty list of testers is not a change when Play has none either', async function planEmptyTesters(): Promise<void> {
  const playStore = createFakePlayStore();
  const surfacePlan = await playTestersSurface.planChanges(
    {
      name: 'Demo',
      projectPath: '.',
      android: {
        name: 'Demo',
        packageName: 'com.demo.app',
        version: '1.0.0',
        versionCode: 1,
        track: 'production',
        projectPath: '.',
        testers: { alpha: [], internal: [] },
      },
    },
    createFakeStoreAccess({ playTestersClient: playStore.client }),
  );

  assert.deepEqual(surfacePlan?.changes, [
    { field: 'internal', live: 'qa@googlegroups.com, team@googlegroups.com', planned: '' },
  ]);
});

test('parsePlayTesters rejects a track that is not a list of groups', function rejectPlayTesters(): void {
  assert.throws(
    function parseTrackWithoutList() {
      return parsePlayTesters({ internal: 'team@googlegroups.com' });
    },
    { message: 'android.testers.internal must be a list of text.' },
  );
});
