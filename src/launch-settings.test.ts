import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  defineConfig,
  loadLaunchSettings,
  createLaunchSettingsFileCode,
} from './launch-settings.ts';

test('defineConfig validates both platforms', function validateBothPlatforms(): void {
  const settings = defineConfig({
    name: 'Demo',
    projectPath: '.',
    ios: {
      name: 'Demo',
      bundleId: 'com.demo.app',
      version: '1.0.0',
      buildNumber: 1,
      scheme: 'Demo',
      projectPath: '.',
    },
    android: {
      name: 'Demo',
      packageName: 'com.demo.app',
      version: '1.0.0',
      versionCode: 1,
      track: 'production',
      projectPath: '.',
    },
  });

  assert.equal(settings.ios?.bundleId, 'com.demo.app');
  assert.equal(settings.android?.versionCode, 1);
});

test('defineConfig validates release metadata options', function validateReleaseMetadata(): void {
  const settings = defineConfig({
    name: 'Demo',
    projectPath: '.',
    ios: {
      name: 'Demo',
      bundleId: 'com.demo.app',
      version: '1.0.0',
      buildNumber: 1,
      scheme: 'Demo',
      projectPath: '.',
      releaseType: 'manual',
    },
    android: {
      name: 'Demo',
      packageName: 'com.demo.app',
      version: '1.0.0',
      versionCode: 1,
      track: 'production',
      projectPath: '.',
      releaseNotes: { 'en-US': 'Faster startup.' },
      rolloutFraction: 0.1,
    },
  });

  assert.equal(settings.ios?.releaseType, 'manual');
  assert.deepEqual(settings.android?.releaseNotes, { 'en-US': 'Faster startup.' });
  assert.equal(settings.android?.rolloutFraction, 0.1);
  assert.throws(function rejectBadFraction() {
    defineConfig({
      name: 'Demo',
      projectPath: '.',
      android: {
        name: 'Demo',
        packageName: 'com.demo.app',
        version: '1.0.0',
        versionCode: 1,
        track: 'production',
        projectPath: '.',
        rolloutFraction: 1,
      },
    });
  }, /rolloutFraction/);
});

test('defineConfig rejects a config with no platforms', function rejectSettingsWithoutPlatforms(): void {
  assert.throws(function defineEmpty() {
    defineConfig({ name: 'Demo', projectPath: '.' });
  }, /ios or android/);
});

test('loadLaunchSettings imports a plain TypeScript config file', async function loadPlainSettingsFile(): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'launch-config-'));
  const settingsPath = join(directory, 'launch.config.ts');
  await writeFile(
    settingsPath,
    "export default { name: 'Demo', projectPath: '.', ios: { name: 'Demo', bundleId: 'com.demo.app', version: '1.0.0', buildNumber: 2, scheme: 'Demo', projectPath: '.' } };\n",
    'utf8',
  );
  const settings = await loadLaunchSettings(settingsPath);

  assert.equal(settings.ios?.buildNumber, 2);
});

test('createLaunchSettingsFileCode includes the Android version code', function createAndroidSettingsFileCode(): void {
  const settingsFileCode = createLaunchSettingsFileCode(
    defineConfig({
      name: 'Demo',
      projectPath: '.',
      android: {
        name: 'Demo',
        packageName: 'com.demo.app',
        version: '1.0.0',
        versionCode: 7,
        track: 'internal',
        projectPath: '.',
      },
    }),
  );

  assert.match(settingsFileCode, /versionCode: 7/);
  assert.match(settingsFileCode, /defineConfig/);
});
