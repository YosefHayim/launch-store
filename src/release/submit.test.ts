import assert from 'node:assert/strict';
import test from 'node:test';

import type { AppleReleaseClient } from '#src/apple/client';
import type { PlayEditClient, PlayRelease } from '#src/google-play/client';
import { submitApp } from '#src/release/submit';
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
        return { id: 'build-4', attributes: { processingState: 'VALID', version: '4' } };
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

test('submit ios attaches the processed build and submits it for review', async function submitIos(): Promise<void> {
  const appleCalls: string[] = [];
  const appSubmission = await submitApp({
    settings: iosSettings,
    platform: 'ios',
    approval: { yes: true },
    dependencies: { appleClient: createAppleClientFake(true, appleCalls) },
  });

  assert.deepEqual(appleCalls, [
    'findBuild',
    'ensureVersion 1.0.0 build-4 afterApproval',
    'submitForReview version-1',
  ]);
  assert.deepEqual(appSubmission, {
    platform: 'ios',
    submitted: true,
    details: ['Version 1.0.0 (build 4)', 'Release afterApproval', 'Review submission submission-1'],
  });
});

test('submit ios stops when App Store Connect has no processed build', async function missingBuild(): Promise<void> {
  const appleCalls: string[] = [];

  await assert.rejects(
    function submitWithoutBuild() {
      return submitApp({
        settings: iosSettings,
        platform: 'ios',
        approval: { yes: true },
        dependencies: { appleClient: createAppleClientFake(false, appleCalls) },
      });
    },
    {
      message:
        'No processed build for version 1.0.0 in App Store Connect. Run launch upload --platform ios first.',
    },
  );
  assert.deepEqual(appleCalls, ['findBuild']);
});

test('submit ios in local mode asks for the exact settings build number', async function exactBuild(): Promise<void> {
  const appleCalls: string[] = [];
  const localSettings: LaunchSettings = { ...iosSettings, appVersionSource: 'local' };

  await assert.rejects(
    function submitWithoutExactBuild() {
      return submitApp({
        settings: localSettings,
        platform: 'ios',
        approval: { yes: true },
        dependencies: { appleClient: createAppleClientFake(false, appleCalls) },
      });
    },
    {
      message:
        'No processed build 1.0.0 (build 4) in App Store Connect. Run launch upload --platform ios first.',
    },
  );
});

test('submit ios makes no store change when the confirmation is declined', async function declined(): Promise<void> {
  const appleCalls: string[] = [];

  await assert.rejects(
    function declinedSubmission() {
      return submitApp({
        settings: iosSettings,
        platform: 'ios',
        approval: {
          yes: false,
          confirmation: {
            async confirm() {
              return false;
            },
          },
        },
        dependencies: { appleClient: createAppleClientFake(true, appleCalls) },
      });
    },
    { message: 'Cancelled.' },
  );
  assert.deepEqual(appleCalls, ['findBuild']);
});

test('submit ios leaves an approved version for launch release', async function approvedVersion(): Promise<void> {
  const appleCalls: string[] = [];
  const appleClient: AppleReleaseClient = {
    ...createAppleClientFake(true, appleCalls),
    async findEditableVersion() {
      return {
        id: 'version-1',
        attributes: { versionString: '1.0.0', appStoreState: 'PENDING_DEVELOPER_RELEASE' },
      };
    },
  };
  const appSubmission = await submitApp({
    settings: iosSettings,
    platform: 'ios',
    approval: { yes: true },
    dependencies: { appleClient },
  });

  assert.deepEqual(appleCalls, []);
  assert.deepEqual(appSubmission, {
    platform: 'ios',
    submitted: false,
    details: ['Version 1.0.0 is already approved. Run launch release to publish it.'],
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

test('submit android on the internal track changes nothing', async function internalTrack(): Promise<void> {
  const appSubmission = await submitApp({
    settings: createAndroidSettings('internal'),
    platform: 'android',
    approval: { yes: true },
    dependencies: {
      async loadServiceAccountKey() {
        throw new Error('The internal track must not load Play credentials.');
      },
    },
  });

  assert.deepEqual(appSubmission, {
    platform: 'android',
    submitted: false,
    details: ['Track internal is already the configured track.'],
  });
});

test('submit android promotes the chosen version code to the configured track', async function promote(): Promise<void> {
  const updatedTracks: string[] = [];
  const updatedReleases: PlayRelease[] = [];
  const playClient: PlayEditClient = {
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
  const appSubmission = await submitApp({
    settings: createAndroidSettings('production'),
    platform: 'android',
    approval: { yes: true },
    dependencies: {
      playVersionCode: '9',
      async loadServiceAccountKey() {
        return 'service-account-key';
      },
      createPlayEditClient() {
        return playClient;
      },
    },
  });

  assert.deepEqual(updatedTracks, ['production']);
  assert.deepEqual(updatedReleases, [
    { versionCodes: ['9'], status: 'inProgress', userFraction: 0.2 },
  ]);
  assert.deepEqual(appSubmission, {
    platform: 'android',
    submitted: true,
    details: ['Version code 9', 'Track production at 20%'],
  });
});

test('submit android promotes from the track given with --from-track', async function promoteFromBeta(): Promise<void> {
  const readTracks: string[] = [];
  const playClient: PlayEditClient = {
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
  const appSubmission = await submitApp({
    settings: createAndroidSettings('production'),
    platform: 'android',
    approval: { yes: true },
    dependencies: {
      playFromTrack: 'beta',
      async loadServiceAccountKey() {
        return 'service-account-key';
      },
      createPlayEditClient() {
        return playClient;
      },
    },
  });

  // The first read finds the newest version code, the second promotes it.
  assert.deepEqual(readTracks, ['beta', 'beta']);
  assert.deepEqual(appSubmission.details, ['Version code 7', 'Track production at 20%']);
});
