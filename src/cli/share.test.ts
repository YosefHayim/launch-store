import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';

import { createProjectFolder, saveSettingsFile } from '#src/cli/settings-folder.fake';
import { runShareCommand } from '#src/cli/share';
import { createQuietUi } from '#src/cli/ui.fake';
import { createMemoryKeychain } from '#src/keychain.fake';
import { saveUploadKeystore } from '#src/saved-upload-keystore';

test('a shared build is signed with the saved upload keystore', async function shareSignedBuild(testContext: TestContext) {
  // The CI variables would win over the saved keystore.
  delete process.env['LAUNCH_ANDROID_UPLOAD_KEYSTORE'];

  const projectFolder = await createProjectFolder(testContext);
  const appFolder = join(projectFolder, 'android', 'app');
  const bundleFolder = join(appFolder, 'build', 'outputs', 'bundle', 'release');

  await mkdir(bundleFolder, { recursive: true });
  await writeFile(join(appFolder, 'build.gradle'), 'versionCode 1\nversionName "0.0.1"\n');
  await writeFile(join(bundleFolder, 'app-release.aab'), 'bundle');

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
  const memoryKeychain = createMemoryKeychain();

  await saveUploadKeystore(
    'com.demo.app',
    {
      keystore: 'a2V5c3RvcmU=',
      storePassword: 'store-secret',
      keyAlias: 'upload-alias',
      keyPassword: 'key-secret',
    },
    memoryKeychain.keychainRunner,
  );

  const gradleRuns: unknown[] = [];

  await runShareCommand({
    ui: createQuietUi(true),
    settingsPath,
    yes: true,
    dependencies: {
      secrets: memoryKeychain.keychainRunner,
      runner: {
        async run(_command, commandArguments, runSettings) {
          const isSignedWithAlias = commandArguments.includes(
            '-Pandroid.injected.signing.key.alias=upload-alias',
          );
          const storeFileFlag = '-Pandroid.injected.signing.store.file=';
          const storeFileArgument = commandArguments.find(function isStoreFile(commandArgument) {
            return commandArgument.startsWith(storeFileFlag);
          });

          assert.ok(storeFileArgument);

          // The keystore file exists only while Gradle runs.
          const keystorePath = storeFileArgument.slice(storeFileFlag.length);
          const keystoreContents = await readFile(keystorePath, 'utf8');

          gradleRuns.push({
            isSignedWithAlias,
            keystoreContents,
            environment: runSettings?.environment,
          });

          return { stdout: '', stderr: '' };
        },
      },
      async loadServiceAccountKey() {
        return '{}';
      },
      createAppSharingClient() {
        return {
          internalappsharingartifacts: {
            async uploadbundle(bundleUpload) {
              bundleUpload.media.body.destroy();

              return { data: { downloadUrl: 'https://play.google.com/apps/test/demo' } };
            },
          },
        };
      },
    },
  });

  assert.deepEqual(gradleRuns, [
    {
      isSignedWithAlias: true,
      keystoreContents: 'keystore',
      environment: {
        'ORG_GRADLE_PROJECT_android.injected.signing.store.password': 'store-secret',
        'ORG_GRADLE_PROJECT_android.injected.signing.key.password': 'key-secret',
      },
    },
  ]);
});
