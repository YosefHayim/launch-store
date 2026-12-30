import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

import { createProjectFolder, saveSettingsFile } from '#src/cli/settings-folder.fake';
import { createRecordingUi } from '#src/cli/ui.fake';
import { runUploadCommand } from '#src/cli/upload';

test('upload --dry-run shows the checks, also when a store key is missing', async function showChecks(testContext: TestContext) {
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
  const shownLines: string[] = [];

  await assert.rejects(
    runUploadCommand({
      ui: createRecordingUi(true, shownLines),
      settingsPath,
      yes: false,
      dryRun: true,
      planDependencies: {
        async doctor() {
          return [
            { code: 'xcode', label: 'Xcode', status: 'ok', detail: 'Xcode 26.6' },
            { code: 'apple.key', label: 'Apple API key', status: 'fail', detail: 'No key saved.' },
          ];
        },
        async liveReader() {
          throw new Error('No key saved.');
        },
      },
    }),
    { message: 'No key saved.' },
  );
  assert.deepEqual(shownLines, [
    'step: ✓ Xcode: Xcode 26.6',
    'error: Apple API key: No key saved.',
  ]);
});
