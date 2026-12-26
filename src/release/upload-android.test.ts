import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import type { CommandRunner } from '#src/command-runner';
import type { PlayEditClient } from '#src/google-play/client';
import type { KeychainRunner } from '#src/keychain';
import { uploadApp } from '#src/release/upload';

const SAVED_KEYSTORE = {
  keystore: Buffer.from('made-up-keystore').toString('base64'),
  storePassword: 'made-up-store-password',
  keyAlias: 'upload',
  keyPassword: 'made-up-key-password',
};

const PLAY_CLIENT: PlayEditClient = {
  edits: {
    async insert() {
      return { data: { id: 'edit-1' } };
    },
    async validate() {
      return {};
    },
    bundles: {
      async list() {
        return { data: { bundles: [{ versionCode: 41 }] } };
      },
      async upload(bundleUpload) {
        bundleUpload.media.body.destroy();

        return { data: { versionCode: 58 } };
      },
    },
    deobfuscationfiles: {
      async upload() {
        return {};
      },
    },
    tracks: {
      async list() {
        return {
          data: {
            tracks: [
              { track: 'production', releases: [{ versionCodes: ['57'], status: 'completed' }] },
            ],
          },
        };
      },
      async get() {
        return { data: { track: 'internal', releases: [] } };
      },
      async update() {
        return {};
      },
    },
    async commit() {
      return {};
    },
  },
};

test('an Android upload builds the version code after the highest on Google Play and signs with the saved upload keystore', async function uploadSignedAndroid(testContext): Promise<void> {
  const projectPath = await mkdtemp(join(tmpdir(), 'launch-android-upload-'));

  testContext.after(function removeProject() {
    return rm(projectPath, { recursive: true, force: true });
  });

  const appDirectory = join(projectPath, 'android', 'app');
  const gradlePath = join(appDirectory, 'build.gradle');
  const bundleFolder = join(appDirectory, 'build', 'outputs', 'bundle', 'release');

  await mkdir(bundleFolder, { recursive: true });
  await writeFile(gradlePath, 'versionCode 1\nversionName "1.0.0"\n');

  let gradleScriptAtBuild = '';
  let signingArguments: readonly string[] = [];
  let signingEnvironment: unknown;
  let signingKeystore = '';
  const runner: CommandRunner = {
    async run(_command, commandArguments, runOptions) {
      gradleScriptAtBuild = await readFile(gradlePath, 'utf8');
      signingArguments = commandArguments;
      signingEnvironment = runOptions?.environment;

      const storeFileFlag = '-Pandroid.injected.signing.store.file=';
      const storeFileArgument = commandArguments.find(
        function isStoreFileArgument(commandArgument) {
          return commandArgument.startsWith(storeFileFlag);
        },
      );

      if (storeFileArgument != null) {
        const keystorePath = storeFileArgument.slice(storeFileFlag.length);

        signingKeystore = await readFile(keystorePath, 'utf8');
      }

      await writeFile(join(bundleFolder, 'app-release.aab'), 'aab');

      return { stdout: '', stderr: '' };
    },
  };
  const secrets: KeychainRunner = {
    async run(_command, commandArguments) {
      assert.ok(commandArguments.includes('android:com.demo.app:upload-keystore'));

      const encodedKeystore = Buffer.from(JSON.stringify(SAVED_KEYSTORE)).toString('base64');

      return { stdout: `b64:${encodedKeystore}\n`, stderr: '' };
    },
  };

  await uploadApp({
    settings: {
      name: 'Demo',
      projectPath,
      android: {
        name: 'Demo',
        projectPath,
        version: '1.2.0',
        packageName: 'com.demo.app',
        track: 'internal',
        versionCode: 1,
      },
    },
    platforms: ['android'],
    dependencies: {
      yes: true,
      runner,
      secrets,
      async loadServiceAccountKey() {
        return 'made-up-service-account';
      },
      createPlayEditClient() {
        return PLAY_CLIENT;
      },
      async doctor() {
        return [];
      },
    },
  });

  assert.ok(gradleScriptAtBuild.includes('versionCode 58\n'));
  assert.ok(signingArguments.includes('-Pandroid.injected.signing.key.alias=upload'));
  assert.equal(signingKeystore, 'made-up-keystore');
  assert.deepEqual(signingEnvironment, {
    'ORG_GRADLE_PROJECT_android.injected.signing.store.password': 'made-up-store-password',
    'ORG_GRADLE_PROJECT_android.injected.signing.key.password': 'made-up-key-password',
  });
});
