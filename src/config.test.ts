import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { defineConfig, loadConfig, printConfig } from './config.ts';

test('defineConfig validates both platforms', function validateBothPlatforms(): void {
  const config = defineConfig({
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

  assert.equal(config.ios?.bundleId, 'com.demo.app');
  assert.equal(config.android?.versionCode, 1);
});

test('defineConfig rejects a config with no platforms', function rejectEmptyConfig(): void {
  assert.throws(function defineEmpty() {
    defineConfig({ name: 'Demo', projectPath: '.' });
  }, /ios or android/);
});

test('loadConfig imports a plain TypeScript config file', async function loadPlainConfig(): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'launch-config-'));
  const configPath = join(directory, 'launch.config.ts');
  await writeFile(
    configPath,
    "export default { name: 'Demo', projectPath: '.', ios: { name: 'Demo', bundleId: 'com.demo.app', version: '1.0.0', buildNumber: 2, scheme: 'Demo', projectPath: '.' } };\n",
    'utf8',
  );
  const config = await loadConfig(configPath);

  assert.equal(config.ios?.buildNumber, 2);
});

test('printConfig includes the Android version code', function printAndroidConfig(): void {
  const text = printConfig(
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

  assert.match(text, /versionCode: 7/);
  assert.match(text, /defineConfig/);
});
