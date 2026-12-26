import assert from 'node:assert/strict';
import test from 'node:test';

import type { AppleDocument, AppleResource } from '#src/apple/documents';
import type { AppleLiveStatus, ApplePhasedRelease, AppleReleaseClient } from '#src/apple/client';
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

test('changeRollout schedules an Apple phased release once', async function scheduleIos(): Promise<void> {
  let existing: ApplePhasedRelease | null = null;
  const calls: string[] = [];
  const client = appleClient(existing, calls);
  const dependencies = {
    appleClient: {
      ...client,
      async getPhasedRelease() {
        return existing;
      },
      async createPhasedRelease() {
        calls.push('start');
        existing = { id: 'phased-1', state: 'INACTIVE' };

        return existing;
      },
    },
  };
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
  assert.deepEqual(calls, ['start']);
});

test('changeRollout pauses an active Apple phased release', async function holdIos(): Promise<void> {
  const calls: string[] = [];
  const client = appleClient({ id: 'phased-1', state: 'ACTIVE' }, calls);
  const change = await changeRollout({
    settings,
    action: 'hold',
    platform: 'ios',
    dependencies: { appleClient: client },
  });

  assert.equal(change.changed, true);
  assert.deepEqual(change.manualBlockers, []);
  assert.deepEqual(calls, ['pause:PAUSED']);
});

test('changeRollout completes an Apple phased release', async function completeIos(): Promise<void> {
  const calls: string[] = [];
  const client = appleClient({ id: 'phased-1', state: 'ACTIVE' }, calls);
  const change = await changeRollout({
    settings,
    action: 'complete',
    platform: 'ios',
    dependencies: { appleClient: client },
  });

  assert.equal(change.changed, true);
  assert.deepEqual(calls, ['pause:COMPLETE']);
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

function appleClient(phased: ApplePhasedRelease | null, calls: string[]): AppleReleaseClient {
  const app: AppleResource = { id: 'app-1', attributes: {} };
  const version: AppleResource = { id: 'version-1', attributes: { versionString: '1.2.0' } };
  const storeStatus: AppleLiveStatus = {
    appId: 'app-1',
    version: '1.2.0',
    appStoreState: null,
    releaseType: null,
    buildNumber: null,
    buildProcessingState: null,
    reviewState: null,
    phasedReleaseState: phased?.state ?? null,
  };

  return {
    async request(): Promise<AppleDocument> {
      return {};
    },
    async findApp() {
      return app;
    },
    async findOrCreateBundleId() {
      return 'bundle-1';
    },
    async createCertificate() {
      return { id: 'cert-1', content: '' };
    },
    async createProfile() {
      return { id: 'profile-1', content: '' };
    },
    async findEditableVersion() {
      return version;
    },
    async findBuild() {
      return null;
    },
    async getPhasedRelease() {
      return phased;
    },
    async createPhasedRelease() {
      return { id: 'phased-1', state: 'INACTIVE' };
    },
    async updatePhasedRelease(_releaseId, targetStatus) {
      calls.push(`pause:${String(targetStatus)}`);

      return { id: 'phased-1', state: targetStatus };
    },
    async getStoreStatus() {
      return storeStatus;
    },
    async ensureVersion() {
      return 'version-1';
    },
    async submitForReview() {
      return 'submission-1';
    },
  };
}
