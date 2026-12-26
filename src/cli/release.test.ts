import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

import { createDemoAppStore } from '#src/apple/apple-api.fake';
import type { AppleDocument } from '#src/apple/documents';
import { runReleaseCommand } from '#src/cli/release';
import { createProjectFolder, saveSettingsFile } from '#src/cli/settings-folder.fake';
import { createQuietUi } from '#src/cli/ui.fake';

test('launch release without --yes changes nothing in the store after a "no"', async function declinedRelease(testContext: TestContext) {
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
