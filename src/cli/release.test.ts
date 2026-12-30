import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

import { createDemoAppStore } from '#src/apple/connection/apple-api.fake';
import type { AppleDocument } from '#src/apple/connection/documents';
import { runReleaseCommand } from '#src/cli/release';
import { createProjectFolder, saveSettingsFile } from '#src/cli/settings-folder.fake';
import { createQuietUi, createRecordingUi } from '#src/cli/ui.fake';

/** An approved iOS version that waits for the developer, and the changes App Store Connect received. */
async function createWaitingVersion(testContext: TestContext) {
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
    versions: [
      {
        id: 'version-1',
        attributes: { versionString: '1.0.0', appStoreState: 'PENDING_DEVELOPER_RELEASE' },
      },
    ],
    async request(method: string, path: string): Promise<AppleDocument> {
      storeChanges.push(`${method} ${path}`);

      return { data: { id: 'release-request-1' } };
    },
  });

  return { settingsPath, appleClient, storeChanges };
}

test('release --json names the released version and prints nothing else', async function reportRelease(testContext: TestContext) {
  const { settingsPath, appleClient } = await createWaitingVersion(testContext);
  const printedLines: string[] = [];
  const shownLines: string[] = [];

  await runReleaseCommand({
    ui: createRecordingUi(true, shownLines),
    out(line) {
      printedLines.push(line);
    },
    settingsPath,
    yes: true,
    isAgentReportRequested: true,
    dependencies: { appleClient },
  });

  assert.deepEqual(shownLines, []);
  assert.deepEqual(printedLines, [
    `{
  "schemaVersion": 1,
  "command": "release",
  "releases": [
    {
      "platform": "ios",
      "released": true,
      "details": [
        "Version 1.0.0",
        "Released to the App Store after approval"
      ]
    }
  ]
}`,
  ]);
});

test('launch release without --yes changes nothing in the store after a "no"', async function declinedRelease(testContext: TestContext) {
  const { settingsPath, appleClient, storeChanges } = await createWaitingVersion(testContext);

  await assert.rejects(
    function releaseAndSayNo() {
      return runReleaseCommand({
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
