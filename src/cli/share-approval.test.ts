import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';

import { createProjectFolder, saveSettingsFile } from '#src/cli/settings-folder.fake';
import { runShareCommand, type ShareCommandRequest } from '#src/cli/share';
import { createQuietUi, createRecordingUi } from '#src/cli/ui.fake';

/** An app with a built AAB, and the package names whose bundle Play received. */
async function createBuiltApp(testContext: TestContext) {
  const projectFolder = await createProjectFolder(testContext);
  const aabPath = join(projectFolder, 'demo.aab');

  await writeFile(aabPath, 'bundle');

  const settingsPath = await saveSettingsFile(projectFolder, {
    name: 'Demo',
    projectPath: projectFolder,
    android: {
      name: 'Demo',
      packageName: 'com.demo.app',
      version: '1.0.0',
      versionCode: 4,
      track: 'production',
      projectPath: projectFolder,
    },
  });
  const sharedPackageNames: string[] = [];
  const shareCommand: ShareCommandRequest = {
    ui: createQuietUi(true),
    settingsPath,
    aabPath,
    yes: true,
    dependencies: {
      async loadServiceAccountKey() {
        return '{}';
      },
      createAppSharingClient() {
        return {
          internalappsharingartifacts: {
            async uploadbundle(bundleUpload) {
              bundleUpload.media.body.destroy();
              sharedPackageNames.push(bundleUpload.packageName);

              return { data: { downloadUrl: 'https://play.google.com/apps/test/demo' } };
            },
          },
        };
      },
    },
  };

  return { sharedPackageNames, shareCommand };
}

test('saying "no" shares no build', async function declineShare(testContext: TestContext) {
  const { sharedPackageNames, shareCommand } = await createBuiltApp(testContext);

  await assert.rejects(runShareCommand({ ...shareCommand, ui: createQuietUi(false), yes: false }), {
    message: 'Cancelled.',
  });
  assert.deepEqual(sharedPackageNames, []);
});

test('share --json prints only the install link report', async function reportSharedBuild(testContext: TestContext) {
  const { shareCommand } = await createBuiltApp(testContext);
  const printedLines: string[] = [];
  const shownLines: string[] = [];

  await runShareCommand({
    ...shareCommand,
    ui: createRecordingUi(true, shownLines),
    out(line) {
      printedLines.push(line);
    },
    isAgentReportRequested: true,
  });

  assert.deepEqual(shownLines, []);
  assert.deepEqual(printedLines, [
    `{
  "schemaVersion": 1,
  "command": "share",
  "sharedBundle": {
    "downloadUrl": "https://play.google.com/apps/test/demo",
    "sha256": null,
    "certificateFingerprint": null
  }
}`,
  ]);
});
