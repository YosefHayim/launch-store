import assert from 'node:assert/strict';
import test, { mock } from 'node:test';

import { createAppleReply, createTestAppleCredentials } from '#src/apple/connection/apple-api.fake';
import { AppleClient } from '#src/apple/connection/client';
import type { PlayEditClient } from '#src/google-play/client';
import {
  findNextIosBuildNumber,
  findNextPlayVersionCode,
  requireUploadedBuild,
} from '#src/release/build-numbers';
import type { AndroidAppSettings } from '#src/settings/android-app';
import type { AppVersionSource, LaunchSettings } from '#src/settings/launch-settings';
import type { IosAppSettings } from '#src/settings/ios-app';

const iosApp: IosAppSettings = {
  name: 'Demo',
  bundleId: 'com.demo.app',
  version: '1.2.0',
  buildNumber: 5,
  scheme: 'Demo',
  projectPath: '.',
};

const androidApp: AndroidAppSettings = {
  name: 'Demo',
  packageName: 'com.demo.app',
  version: '1.2.0',
  versionCode: 5,
  track: 'production',
  projectPath: '.',
};

function createSettings(appVersionSource: AppVersionSource): LaunchSettings {
  return { name: 'Demo', projectPath: '.', ios: iosApp, android: androidApp, appVersionSource };
}

/** A real AppleClient whose App Store Connect answers every GET with these builds. */
function createAppleClientWithBuilds(builds: unknown[]): {
  client: AppleClient;
  appleFetch: ReturnType<typeof mock.fn<typeof fetch>>;
} {
  const appleFetch = mock.fn<typeof fetch>(async function replyWithBuilds() {
    return createAppleReply({ data: builds });
  });
  const client = new AppleClient(createTestAppleCredentials(), {
    fetchImpl: appleFetch,
    maxRetries: 0,
  });

  return { client, appleFetch };
}

function createBuild(id: string, buildNumber: string): unknown {
  return { type: 'builds', id, attributes: { version: buildNumber, processingState: 'VALID' } };
}

/** A Play client whose edit lists these uploaded bundles and track version codes. */
function createPlayClientWithVersionCodes(
  bundleVersionCodes: number[],
  trackVersionCodes: string[],
): { client: PlayEditClient; calls: string[] } {
  const calls: string[] = [];
  const client: PlayEditClient = {
    edits: {
      async insert() {
        calls.push('insert');

        return { data: { id: 'edit-1' } };
      },
      async validate() {
        calls.push('validate');
      },
      bundles: {
        async list() {
          calls.push('list bundles');

          return {
            data: {
              bundles: bundleVersionCodes.map(function createBundle(versionCode) {
                return { versionCode };
              }),
            },
          };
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
          calls.push('list tracks');

          return {
            data: {
              tracks: [
                {
                  track: 'production',
                  releases: [{ versionCodes: trackVersionCodes, status: 'completed' }],
                },
              ],
            },
          };
        },
        async get() {
          return { data: { track: 'production', releases: [] } };
        },
        async update() {
          calls.push('update');
        },
      },
      async commit() {
        calls.push('commit');
      },
    },
  };

  return { client, calls };
}

test('the next iOS build number is one above the highest uploaded build', async function nextIos(): Promise<void> {
  const { client, appleFetch } = createAppleClientWithBuilds([
    createBuild('build-41', '41'),
    createBuild('build-12', '12.1'),
  ]);
  const buildNumber = await findNextIosBuildNumber({
    client,
    appId: 'app-1',
    iosApp,
    settings: createSettings('remote'),
  });
  const buildsUrl = new URL(String(appleFetch.mock.calls[0]?.arguments[0]));

  assert.equal(buildNumber, 42);
  assert.equal(buildsUrl.searchParams.get('filter[app]'), 'app-1');
  assert.equal(buildsUrl.searchParams.get('sort'), '-uploadedDate');
});

test('the next iOS build number never goes below the settings build number', async function settingsFloor(): Promise<void> {
  const { client } = createAppleClientWithBuilds([createBuild('build-2', '2')]);
  const buildNumber = await findNextIosBuildNumber({
    client,
    appId: 'app-1',
    iosApp,
    settings: createSettings('remote'),
  });

  assert.equal(buildNumber, 5);
});

test('the first iOS upload uses the settings build number', async function firstUpload(): Promise<void> {
  const { client } = createAppleClientWithBuilds([]);
  const buildNumber = await findNextIosBuildNumber({
    client,
    appId: 'app-1',
    iosApp,
    settings: createSettings('remote'),
  });

  assert.equal(buildNumber, 5);
});

test('local mode uses the settings build number without asking App Store Connect', async function localIos(): Promise<void> {
  const { client, appleFetch } = createAppleClientWithBuilds([createBuild('build-41', '41')]);
  const buildNumber = await findNextIosBuildNumber({
    client,
    appId: 'app-1',
    iosApp,
    settings: createSettings('local'),
  });

  assert.equal(buildNumber, 5);
  assert.equal(appleFetch.mock.callCount(), 0);
});

test('the next Play version code is one above the highest bundle or track code', async function nextPlay(): Promise<void> {
  const play = createPlayClientWithVersionCodes([14, 9], ['16']);
  const versionCode = await findNextPlayVersionCode(
    play.client,
    androidApp,
    createSettings('remote'),
  );

  assert.equal(versionCode, 17);
  // Reading opens an edit and never validates or commits it.
  assert.deepEqual(play.calls, ['insert', 'list bundles', 'list tracks']);
});

test('the first Play upload uses the settings version code', async function firstPlayUpload(): Promise<void> {
  const play = createPlayClientWithVersionCodes([], []);
  const versionCode = await findNextPlayVersionCode(
    play.client,
    androidApp,
    createSettings('remote'),
  );

  assert.equal(versionCode, 5);
});

test('local mode uses the settings version code without asking Play', async function localPlay(): Promise<void> {
  const play = createPlayClientWithVersionCodes([14], []);
  const versionCode = await findNextPlayVersionCode(
    play.client,
    androidApp,
    createSettings('local'),
  );

  assert.equal(versionCode, 5);
  assert.deepEqual(play.calls, []);
});

test('a version code above the Play limit is refused', async function playLimit(): Promise<void> {
  const play = createPlayClientWithVersionCodes([2_100_000_000], []);

  await assert.rejects(
    function findCodeAboveLimit() {
      return findNextPlayVersionCode(play.client, androidApp, createSettings('remote'));
    },
    { message: 'Version code 2100000001 is above 2100000000, the highest Play accepts.' },
  );
});

test('remote mode sends on the newest processed build of the version', async function newestBuild(): Promise<void> {
  const { client, appleFetch } = createAppleClientWithBuilds([createBuild('build-9', '9')]);
  const uploadedBuild = await requireUploadedBuild({
    client,
    appId: 'app-1',
    iosApp,
    settings: createSettings('remote'),
  });
  const buildsUrl = new URL(String(appleFetch.mock.calls[0]?.arguments[0]));

  assert.deepEqual(uploadedBuild, { id: 'build-9', label: '1.2.0 (build 9)' });
  assert.equal(buildsUrl.searchParams.get('filter[version]'), null);
  assert.equal(buildsUrl.searchParams.get('sort'), '-uploadedDate');
});

test('local mode sends on the exact settings build number', async function exactBuild(): Promise<void> {
  const { client, appleFetch } = createAppleClientWithBuilds([createBuild('build-5', '5')]);
  const uploadedBuild = await requireUploadedBuild({
    client,
    appId: 'app-1',
    iosApp,
    settings: createSettings('local'),
  });
  const buildsUrl = new URL(String(appleFetch.mock.calls[0]?.arguments[0]));

  assert.deepEqual(uploadedBuild, { id: 'build-5', label: '1.2.0 (build 5)' });
  assert.equal(buildsUrl.searchParams.get('filter[version]'), '5');
});
