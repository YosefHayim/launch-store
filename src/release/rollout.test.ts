import assert from 'node:assert/strict';
import test from 'node:test';

import { createDemoAppStore } from '#src/apple/connection/apple-api.fake';
import type { AppleDocument } from '#src/apple/connection/documents';
import type { AppleRequestClient } from '#src/apple/connection/client';
import type { PlayEditClient, PlayRelease } from '#src/google-play/client';
import { changeRollout } from '#src/release/rollout';
import type { LaunchSettings } from '#src/settings/launch-settings';

const settings: LaunchSettings = {
  name: 'Demo',
  projectPath: '.',
  ios: {
    name: 'Demo',
    bundleId: 'com.demo.app',
    version: '1.2.0',
    buildNumber: 7,
    scheme: 'Demo',
    projectPath: '.',
  },
  android: {
    name: 'Demo',
    packageName: 'com.demo.app',
    version: '1.2.0',
    versionCode: 7,
    track: 'production',
    projectPath: '.',
  },
};

interface SentChange {
  method: string;
  path: string;
  document: unknown;
}

const activePhasedRelease: AppleDocument = {
  data: { id: 'phased-1', attributes: { phasedReleaseState: 'ACTIVE' } },
};

function createStateChange(phasedReleaseState: string): SentChange {
  return {
    method: 'PATCH',
    path: '/appStoreVersionPhasedReleases/phased-1',
    document: {
      data: {
        id: 'phased-1',
        type: 'appStoreVersionPhasedReleases',
        attributes: { phasedReleaseState },
      },
    },
  };
}

test('changeRollout schedules an Apple phased release once', async function scheduleIos(): Promise<void> {
  const sentChanges: SentChange[] = [];
  const dependencies = { appleClient: createPhasedReleaseStore({ data: null }, sentChanges) };
  const first = await changeRollout({
    settings,
    action: 'schedule',
    platform: 'ios',
    dependencies,
  });
  const second = await changeRollout({
    settings,
    action: 'schedule',
    platform: 'ios',
    dependencies,
  });

  assert.equal(first.changed, true);
  assert.ok(first.detail.includes('INACTIVE'));
  assert.equal(second.changed, false);
  assert.ok(second.detail.includes('already scheduled'));
  assert.deepEqual(sentChanges, [
    {
      method: 'POST',
      path: '/appStoreVersionPhasedReleases',
      document: {
        data: {
          type: 'appStoreVersionPhasedReleases',
          attributes: { phasedReleaseState: 'INACTIVE' },
          relationships: {
            appStoreVersion: { data: { type: 'appStoreVersions', id: 'version-1' } },
          },
        },
      },
    },
  ]);
});

test('changeRollout pauses an active Apple phased release', async function holdIos(): Promise<void> {
  const sentChanges: SentChange[] = [];
  const client = createPhasedReleaseStore(activePhasedRelease, sentChanges);
  const change = await changeRollout({
    settings,
    action: 'hold',
    platform: 'ios',
    dependencies: { appleClient: client },
  });

  assert.equal(change.changed, true);
  assert.deepEqual(change.manualBlockers, []);
  assert.deepEqual(sentChanges, [createStateChange('PAUSED')]);
});

test('changeRollout completes an Apple phased release', async function completeIos(): Promise<void> {
  const sentChanges: SentChange[] = [];
  const client = createPhasedReleaseStore(activePhasedRelease, sentChanges);
  const change = await changeRollout({
    settings,
    action: 'complete',
    platform: 'ios',
    dependencies: { appleClient: client },
  });

  assert.equal(change.changed, true);
  assert.deepEqual(sentChanges, [createStateChange('COMPLETE')]);
});

test('changeRollout completes the staged Play release without a user fraction', async function completeAndroid(): Promise<void> {
  const updatedReleases: PlayRelease[] = [];
  const client: PlayEditClient = {
    edits: {
      async insert() {
        return { data: { id: 'edit-1' } };
      },
      async validate() {},
      bundles: {
        async list() {
          return { data: {} };
        },
        async upload() {
          return { data: {} };
        },
      },
      deobfuscationfiles: {
        async upload() {
          return { data: {} };
        },
      },
      tracks: {
        async list() {
          return { data: { tracks: [] } };
        },
        async get() {
          return {
            data: {
              track: 'production',
              releases: [{ versionCodes: ['12'], status: 'inProgress', userFraction: 0.05 }],
            },
          };
        },
        async update(trackUpdate) {
          updatedReleases.push(...trackUpdate.requestBody.releases);
        },
      },
      async commit() {},
    },
  };
  const change = await changeRollout({
    settings,
    action: 'complete',
    platform: 'android',
    dependencies: {
      async loadServiceAccountKey() {
        return '{}';
      },
      createPlayEditClient() {
        return client;
      },
    },
  });

  assert.deepEqual(updatedReleases, [{ versionCodes: ['12'], status: 'completed' }]);
  assert.equal(change.changed, true);
});

test('changeRollout reports Play scheduling as an exact manual blocker', async function scheduleAndroid(): Promise<void> {
  const change = await changeRollout({
    settings,
    action: 'schedule',
    platform: 'android',
    dependencies: {
      createPlayEditClient() {
        throw new Error('Play client must not be used to schedule.');
      },
    },
  });

  assert.equal(change.changed, false);
  assert.equal(change.manualBlockers.length, 1);
  assert.equal(change.manualBlockers[0]?.code, 'PLAY_ROLLOUT_SCHEDULE');
  assert.ok((change.manualBlockers[0]?.source ?? '').includes('edits.tracks/update'));
});

test('changeRollout halts the active Play release', async function holdAndroid(): Promise<void> {
  let updatedStatus = '';
  const client: PlayEditClient = {
    edits: {
      async insert() {
        return { data: { id: 'edit-1' } };
      },
      async validate() {},
      bundles: {
        async list() {
          return { data: {} };
        },
        async upload() {
          return { data: {} };
        },
      },
      deobfuscationfiles: {
        async upload() {
          return { data: {} };
        },
      },
      tracks: {
        async list() {
          return { data: { tracks: [] } };
        },
        async get() {
          return {
            data: {
              track: 'production',
              releases: [{ versionCodes: ['12'], status: 'inProgress', userFraction: 0.05 }],
            },
          };
        },
        async update(trackUpdate) {
          updatedStatus = trackUpdate.requestBody.releases[0]?.status ?? '';
        },
      },
      async commit() {},
    },
  };
  const change = await changeRollout({
    settings,
    action: 'hold',
    platform: 'android',
    dependencies: {
      async loadServiceAccountKey() {
        return '{}';
      },
      createPlayEditClient() {
        return client;
      },
    },
  });

  assert.equal(updatedStatus, 'halted');
  assert.equal(change.changed, true);
  assert.ok(change.detail.includes('production: halted 12'));
});

function createPhasedReleaseStore(
  startingRelease: AppleDocument,
  sentChanges: SentChange[],
): AppleRequestClient {
  let phasedRelease = startingRelease;

  return createDemoAppStore({
    versions: [{ id: 'version-1', attributes: { versionString: '1.2.0' } }],
    async request(method: string, path: string, document?: unknown): Promise<AppleDocument> {
      if (method == 'GET') {
        return phasedRelease;
      }

      sentChanges.push({ method, path, document });

      if (method == 'POST') {
        phasedRelease = {
          data: { id: 'phased-1', attributes: { phasedReleaseState: 'INACTIVE' } },
        };
      }

      return phasedRelease;
    },
  });
}
