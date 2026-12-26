import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

import { createDemoAppStore } from '#src/apple/apple-api.fake';
import type { AppleDocument } from '#src/apple/documents';
import { createProjectFolder, saveSettingsFile } from '#src/cli/settings-folder.fake';
import { runSubmitCommand } from '#src/cli/submit';
import { createQuietUi } from '#src/cli/ui.fake';
import type { PlayEditClient } from '#src/google-play/client';
import type { SubmitDependencies } from '#src/release/submit';

/** An Android app whose beta track has version codes 7 and 9, and the promotions Play received. */
async function createAndroidAppInBeta(testContext: TestContext) {
  const projectFolder = await createProjectFolder(testContext);
  const settingsPath = await saveSettingsFile(projectFolder, {
    name: 'Demo',
    projectPath: projectFolder,
    android: {
      name: 'Demo',
      packageName: 'com.demo.app',
      version: '1.0.0',
      versionCode: 9,
      track: 'production',
      projectPath: projectFolder,
    },
  });
  const promotions: unknown[] = [];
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
          if (trackLookup.track == 'beta') {
            return {
              data: {
                track: 'beta',
                releases: [
                  { versionCodes: ['9'], status: 'completed' },
                  { versionCodes: ['7'], status: 'completed' },
                ],
              },
            };
          }

          return { data: { track: trackLookup.track, releases: [] } };
        },
        async update(trackUpdate) {
          const versionCodes = trackUpdate.requestBody.releases.map(
            function pickVersionCodes(release) {
              return release.versionCodes;
            },
          );

          promotions.push({ track: trackUpdate.track, versionCodes });
        },
      },
      async commit() {},
    },
  };

  const dependencies: SubmitDependencies = {
    async loadServiceAccountKey() {
      return 'made-up-service-account';
    },
    createPlayEditClient() {
      return playClient;
    },
  };

  return { settingsPath, promotions, dependencies };
}

test('--version-code and --from-track pick the Play release that launch submit promotes', async function promoteChosenRelease(testContext: TestContext) {
  const { settingsPath, promotions, dependencies } = await createAndroidAppInBeta(testContext);

  await runSubmitCommand({
    ui: createQuietUi(true),
    settingsPath,
    versionCode: '7',
    fromTrack: 'beta',
    yes: true,
    dependencies,
  });

  assert.deepEqual(promotions, [{ track: 'production', versionCodes: [['7']] }]);
});

test('launch submit without --yes promotes nothing on Google Play after a "no"', async function declinedPromotion(testContext: TestContext) {
  const { settingsPath, promotions, dependencies } = await createAndroidAppInBeta(testContext);

  await assert.rejects(
    function promoteAndSayNo() {
      return runSubmitCommand({
        ui: createQuietUi(false),
        settingsPath,
        fromTrack: 'beta',
        yes: false,
        dependencies,
      });
    },
    { message: 'Cancelled.' },
  );
  assert.deepEqual(promotions, []);
});

test('launch submit without --yes changes nothing in App Store Connect after a "no"', async function declinedSubmit(testContext: TestContext) {
  const projectFolder = await createProjectFolder(testContext);
  const settingsPath = await saveSettingsFile(projectFolder, {
    name: 'Demo',
    projectPath: projectFolder,
    ios: {
      name: 'Demo',
      bundleId: 'com.demo.app',
      version: '1.0.0',
      buildNumber: 4,
      scheme: 'Demo',
      projectPath: projectFolder,
    },
  });
  const storeChanges: string[] = [];
  const appleClient = createDemoAppStore({
    versions: [],
    async request(method: string, path: string): Promise<AppleDocument> {
      if (path.startsWith('/builds?')) {
        return {
          data: [{ id: 'build-4', attributes: { processingState: 'VALID', version: '4' } }],
        };
      }

      storeChanges.push(`${method} ${path}`);

      return { data: { id: 'created-1', attributes: {} } };
    },
  });

  await assert.rejects(
    function submitAndSayNo() {
      return runSubmitCommand({
        ui: createQuietUi(false),
        settingsPath,
        yes: false,
        dependencies: { appleClient },
      });
    },
    { message: 'Cancelled.' },
  );
  assert.deepEqual(storeChanges, []);
});
