import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { compileAndroid, compileIos } from '#src/release/compile-app';
import type { CommandRunner } from '#src/command-runner';

const signing = {
  bundleIdId: 'bundle-1',
  certificateId: 'cert-1',
  certificateName: 'Demo Distribution',
  profileName: 'Demo App Store',
  teamId: 'TEAM1',
  identityAccount: 'ios:com.demo.app:identity',
};

test('compileIos archives, exports, and returns the IPA', async function buildIos(): Promise<void> {
  const projectPath = await mkdtemp(join(tmpdir(), 'launch-ios-'));
  await mkdir(join(projectPath, 'ios', 'Demo.xcodeproj'), { recursive: true });
  const commands: string[][] = [];
  const runner: CommandRunner = {
    async run(command, commandArguments) {
      commands.push([command, ...commandArguments]);

      const isIpaExport = commandArguments.includes('-exportArchive');

      if (isIpaExport) {
        // The output path follows the -exportPath flag name.
        const exportPath = commandArguments[commandArguments.indexOf('-exportPath') + 1] ?? '';
        await writeFile(join(exportPath, 'Demo.ipa'), 'ipa');
      }

      return { stdout: '', stderr: '' };
    },
  };
  const ipaPath = await compileIos(
    {
      name: 'Demo',
      bundleId: 'com.demo.app',
      version: '1.0.0',
      buildNumber: 1,
      scheme: 'Demo',
      projectPath,
    },
    signing,
    runner,
  );
  const exportCommand = commands.find(function isExport(command) {
    return command.includes('-exportOptionsPlist');
  });
  // The plist path follows the -exportOptionsPlist flag name.
  const plistPath = exportCommand?.[exportCommand.indexOf('-exportOptionsPlist') + 1] ?? '';

  assert.ok(ipaPath.endsWith('Demo.ipa'));
  assert.equal(commands[0]?.[2], 'Demo.xcodeproj');
  assert.ok((await readFile(plistPath, 'utf8')).includes('<string>TEAM1</string>'));
});

test('compileAndroid runs Gradle and returns the AAB', async function buildAndroid(): Promise<void> {
  const projectPath = await mkdtemp(join(tmpdir(), 'launch-android-'));
  const ipaFolder = join(projectPath, 'android', 'app', 'build', 'outputs', 'bundle', 'release');
  await mkdir(ipaFolder, { recursive: true });
  const runner: CommandRunner = {
    async run(command, commandArguments, runSettings) {
      assert.equal(command, './gradlew');
      assert.deepEqual(commandArguments, ['bundleRelease']);
      assert.equal(runSettings?.cwd, join(projectPath, 'android'));
      await writeFile(join(ipaFolder, 'app-release.aab'), 'aab');

      return { stdout: '', stderr: '' };
    },
  };
  const aabPath = await compileAndroid(
    {
      name: 'Demo',
      packageName: 'com.demo.app',
      version: '1.0.0',
      versionCode: 1,
      track: 'production',
      projectPath,
    },
    runner,
  );

  assert.ok(aabPath.endsWith('app-release.aab'));
});
