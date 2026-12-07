import assert from 'node:assert/strict';
import test from 'node:test';

import type { AppleReleaseClient } from '#src/apple/client';
import type { PlayEditClient, PlayRelease } from '#src/google-play/play-releases';
import { releaseApp } from '#src/release/release';
import type { LaunchSettings } from '#src/settings/launch-settings';

const iosSettings: LaunchSettings = {
  name: 'Demo',
  projectPath: '.',
  ios: {
    name: 'Demo',
    bundleId: 'com.demo.app',
    version: '1.0.0',
    buildNumber: 4,
    scheme: 'Demo',
    projectPath: '.',
  },
};

function createAppleClientFake(
  hasProcessedBuild: boolean,
  appleCalls: string[],
): AppleReleaseClient {
  return {
    async findApp() {
      return { id: 'app-1', attributes: {} };
    },
    async request() {
      return { data: [] };
    },
    async findBuild() {
      appleCalls.push('findBuild');

      if (hasProcessedBuild) {
        return { id: 'build-4', attributes: { processingState: 'VALID' } };
      }

      return null;
    },
    async getPhasedRelease() {
      return null;
    },
    async createPhasedRelease() {
      return { id: 'phased-1', state: 'INACTIVE' };
    },
    async updatePhasedRelease() {
      return { id: 'phased-1', state: 'ACTIVE' };
    },
    async getStoreStatus(appId, version) {
      return {
        appId,
        version,
        appStoreState: null,
        releaseType: null,
        buildNumber: null,
        buildProcessingState: null,
        reviewState: null,
        phasedReleaseState: null,
      };
    },
    async ensureVersion(_appId, versionString, buildId, releaseType) {
      appleCalls.push(`ensureVersion ${versionString} ${buildId} ${String(releaseType)}`);

      return 'version-1';
    },
    async submitForReview(_appId, versionId) {
      appleCalls.push(`submitForReview ${versionId}`);

      return 'submission-1';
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
      return null;
    },
  };
}

test('release ios attaches the processed build and submits it for review', async function releaseIos(): Promise<void> {
  const appleCalls: string[] = [];
  const appRelease = await releaseApp(
    iosSettings,
    'ios',
    { yes: true },
    { appleClient: createAppleClientFake(true, appleCalls) },
  );

  assert.deepEqual(appleCalls, [
    'findBuild',
    'ensureVersion 1.0.0 build-4 afterApproval',
    'submitForReview version-1',
  ]);
  assert.deepEqual(appRelease, {
    platform: 'ios',
    released: true,
    details: ['Version 1.0.0 (build 4)', 'Release afterApproval', 'Review submission submission-1'],
  });
});

test('release ios stops when App Store Connect has no processed build', async function missingBuild(): Promise<void> {
  const appleCalls: string[] = [];

  await assert.rejects(
    function releaseWithoutBuild() {
      return releaseApp(
        iosSettings,
        'ios',
        { yes: true },
        { appleClient: createAppleClientFake(false, appleCalls) },
      );
    },
    {
      message:
        'No processed build 1.0.0 (build 4) in App Store Connect. Run launch ship --platform ios first.',
    },
  );
  assert.deepEqual(appleCalls, ['findBuild']);
});

test('release ios makes no store change when the confirmation is declined', async function declined(): Promise<void> {
  const appleCalls: string[] = [];

  await assert.rejects(
    function declinedRelease() {
      return releaseApp(
        iosSettings,
        'ios',
        {
          yes: false,
          confirmation: {
            async confirm() {
              return false;
            },
          },
        },
        { appleClient: createAppleClientFake(true, appleCalls) },
      );
    },
    { message: 'Cancelled.' },
  );
  assert.deepEqual(appleCalls, ['findBuild']);
});

test('release ios releases a version that waits for the developer after approval', async function releaseApproved(): Promise<void> {
  const appleRequests: string[] = [];
  const appleClient: AppleReleaseClient = {
    ...createAppleClientFake(true, []),
    async findEditableVersion() {
      return {
        id: 'version-1',
        attributes: { versionString: '1.0.0', appStoreState: 'PENDING_DEVELOPER_RELEASE' },
      };
    },
    async request(method, path) {
      appleRequests.push(`${method} ${path}`);

      return { data: { id: 'release-request-1', type: 'appStoreVersionReleaseRequests' } };
    },
  };
  const appRelease = await releaseApp(iosSettings, 'ios', { yes: true }, { appleClient });

  assert.deepEqual(appleRequests, ['POST /appStoreVersionReleaseRequests']);
  assert.deepEqual(appRelease, {
    platform: 'ios',
    released: true,
    details: ['Version 1.0.0', 'Released to the App Store after approval'],
  });
});

function createAndroidSettings(track: string): LaunchSettings {
  return {
    name: 'Demo',
    projectPath: '.',
    android: {
      name: 'Demo',
      packageName: 'com.demo.app',
      version: '1.0.0',
      versionCode: 7,
      track,
      projectPath: '.',
      rolloutFraction: 0.2,
    },
  };
}

test('release android on the internal track changes nothing', async function internalTrack(): Promise<void> {
  const appRelease = await releaseApp(
    createAndroidSettings('internal'),
    'android',
    { yes: true },
    {
      async loadServiceAccountKey() {
        throw new Error('The internal track must not load Play credentials.');
      },
    },
  );

  assert.deepEqual(appRelease, {
    platform: 'android',
    released: false,
    details: ['Track internal already has version code 7.'],
  });
});

test('release android promotes the chosen version code to the configured track', async function promote(): Promise<void> {
  const updatedTracks: string[] = [];
  const updatedReleases: PlayRelease[] = [];
  const playClient: PlayEditClient = {
    edits: {
      async insert() {
        return { data: { id: 'edit-1' } };
      },
      async validate() {},
      bundles: {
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
            data: { track: 'internal', releases: [{ versionCodes: ['9'], status: 'completed' }] },
          };
        },
        async update(trackUpdate) {
          updatedTracks.push(trackUpdate.track);
          updatedReleases.push(...trackUpdate.requestBody.releases);
        },
      },
      async commit() {},
    },
  };
  const appRelease = await releaseApp(
    createAndroidSettings('production'),
    'android',
    { yes: true },
    {
      playVersionCode: '9',
      async loadServiceAccountKey() {
        return 'service-account-key';
      },
      createPlayEditClient() {
        return playClient;
      },
    },
  );

  assert.deepEqual(updatedTracks, ['production']);
  assert.deepEqual(updatedReleases, [
    { versionCodes: ['9'], status: 'inProgress', userFraction: 0.2 },
  ]);
  assert.deepEqual(appRelease, {
    platform: 'android',
    released: true,
    details: ['Version code 9', 'Track production at 20%'],
  });
});

test('release android promotes from the track given with --from-track', async function promoteFromBeta(): Promise<void> {
  const readTracks: string[] = [];
  const playClient: PlayEditClient = {
    edits: {
      async insert() {
        return { data: { id: 'edit-1' } };
      },
      async validate() {},
      bundles: {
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
        async get(trackLookup) {
          readTracks.push(trackLookup.track);

          return {
            data: { track: 'beta', releases: [{ versionCodes: ['7'], status: 'completed' }] },
          };
        },
        async update() {},
      },
      async commit() {},
    },
  };
  const appRelease = await releaseApp(
    createAndroidSettings('production'),
    'android',
    { yes: true },
    {
      playFromTrack: 'beta',
      async loadServiceAccountKey() {
        return 'service-account-key';
      },
      createPlayEditClient() {
        return playClient;
      },
    },
  );

  assert.deepEqual(readTracks, ['beta']);
  assert.equal(appRelease.released, true);
});
