import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

import { createDemoAppStore } from '#src/apple/connection/apple-api.fake';
import type { AppleDocument } from '#src/apple/connection/documents';
import { createProjectFolder, saveSettingsFile } from '#src/cli/settings-folder.fake';
import { runSubmitCommand } from '#src/cli/submit';
import { createQuietUi, createRecordingUi } from '#src/cli/ui.fake';
import type { PlayEditClient } from '#src/google-play/client';
import type { SubmitDependencies } from '#src/release/submit';
import { parseDocument, requireFields } from '#src/unknown-fields';

/** An Android app whose beta track has version codes 7 and 9, and the promotions Play received. */
async function createAndroidAppInBeta(testContext: TestContext, rolloutFraction = 0.5) {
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
      rolloutFraction,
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

test('launch submit says that nothing was submitted when there was nothing to submit', async function submitNothing(testContext: TestContext) {
  const { settingsPath, dependencies } = await createAndroidAppInBeta(testContext);
  const shownLines: string[] = [];

  await runSubmitCommand({
    ui: createRecordingUi(true, shownLines),
    settingsPath,
    fromTrack: 'production',
    yes: true,
    dependencies,
  });

  assert.equal(shownLines.at(-1), 'outro: Nothing was submitted.');
});

test('a rollout share of 0.07 shows as 7%', async function showRoundedShare(testContext: TestContext) {
  const { settingsPath, dependencies } = await createAndroidAppInBeta(testContext, 0.07);
  const shownLines: string[] = [];

  await runSubmitCommand({
    ui: createRecordingUi(true, shownLines),
    settingsPath,
    fromTrack: 'beta',
    yes: true,
    dependencies,
  });

  assert.ok(shownLines.includes('step:   - Track production at 7%'));
});

/** An iOS app with build 4 in App Store Connect, and an Android app that Play refuses. */
async function createSubmitThatStopsAtAndroid(testContext: TestContext) {
  const projectFolder = await createProjectFolder(testContext);
  const app = { name: 'Demo', version: '1.0.0', projectPath: projectFolder };
  const settingsPath = await saveSettingsFile(projectFolder, {
    name: 'Demo',
    projectPath: projectFolder,
    ios: { ...app, bundleId: 'com.demo.app', buildNumber: 4, scheme: 'Demo' },
    android: { ...app, packageName: 'com.demo.app', versionCode: 9, track: 'production' },
  });
  const appleClient = createDemoAppStore({
    versions: [],
    async request(_method: string, path: string): Promise<AppleDocument> {
      if (path.startsWith('/builds?')) {
        return {
          data: [{ id: 'build-4', attributes: { processingState: 'VALID', version: '4' } }],
        };
      }

      return { data: { id: 'created-1', attributes: {} } };
    },
  });
  const dependencies: SubmitDependencies = {
    appleClient,
    async loadServiceAccountKey() {
      throw new Error('No Play key saved.');
    },
  };

  return { settingsPath, dependencies };
}

test('launch submit still shows the iOS submission when Android fails', async function showFinishedPlatform(testContext: TestContext) {
  const { settingsPath, dependencies } = await createSubmitThatStopsAtAndroid(testContext);
  const shownLines: string[] = [];

  await assert.rejects(
    runSubmitCommand({
      ui: createRecordingUi(true, shownLines),
      settingsPath,
      yes: true,
      dependencies,
    }),
    { message: 'No Play key saved.' },
  );
  assert.deepEqual(shownLines, [
    'step: ios',
    'step:   - Version 1.0.0 (build 4)',
    'step:   - Release afterApproval',
    'step:   - Review submission created-1',
    'outro: Stopped at android. What launch did before that is listed above.',
  ]);
});

test('launch submit --json reports the iOS submission when Android fails', async function reportFinishedPlatform(testContext: TestContext) {
  const { settingsPath, dependencies } = await createSubmitThatStopsAtAndroid(testContext);
  const reports: string[] = [];

  await assert.rejects(
    runSubmitCommand({
      ui: createQuietUi(true),
      out(report) {
        reports.push(report);
      },
      settingsPath,
      yes: true,
      isAgentReportRequested: true,
      dependencies,
    }),
    { message: 'No Play key saved.' },
  );

  const submitReport = requireFields(parseDocument(reports.join(''), 'submit json'), 'submit json');

  assert.deepEqual(submitReport['failed'], { platform: 'android', message: 'No Play key saved.' });
  assert.deepEqual(submitReport['submissions'], [
    {
      platform: 'ios',
      submitted: true,
      details: ['Version 1.0.0 (build 4)', 'Release afterApproval', 'Review submission created-1'],
    },
  ]);
});

test('--version-code and --from-track are refused when only iOS is submitted', async function refusePlayFlags(testContext: TestContext) {
  const { settingsPath, dependencies } = await createSubmitThatStopsAtAndroid(testContext);
  const usageProblem = {
    message: '--version-code and --from-track are for Android; this run submits only iOS.',
  };

  await assert.rejects(
    runSubmitCommand({
      ui: createQuietUi(true),
      settingsPath,
      platform: 'ios',
      versionCode: '42',
      yes: true,
      dependencies,
    }),
    usageProblem,
  );
  await assert.rejects(
    runSubmitCommand({
      ui: createQuietUi(true),
      settingsPath,
      platform: 'ios',
      fromTrack: 'beta',
      yes: true,
      dependencies,
    }),
    usageProblem,
  );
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
