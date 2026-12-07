import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { compileAndroid, compileIos } from './build.ts';
import type { CommandRunner } from './command-runner.ts';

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
    async run(command, args) {
      commands.push([command, ...args]);

      const isIpaExport = args.includes('-exportArchive');

      if (isIpaExport) {
        // The output path follows the -exportPath flag name.
        const exportPath = args[args.indexOf('-exportPath') + 1] ?? '';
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
  const exportOptions = commands.find(function isExport(command) {
    return command.includes('-exportOptionsPlist');
  });
  // The plist path follows the -exportOptionsPlist flag name.
  const plistPath = exportOptions?.[exportOptions.indexOf('-exportOptionsPlist') + 1] ?? '';

  assert.match(ipaPath, /Demo\.ipa$/);
  assert.equal(commands[0]?.[2], 'Demo.xcodeproj');
  assert.match(await readFile(plistPath, 'utf8'), /<string>TEAM1<\/string>/);
});

test('compileAndroid runs Gradle and returns the AAB', async function buildAndroid(): Promise<void> {
  const projectPath = await mkdtemp(join(tmpdir(), 'launch-android-'));
  const outputDirectory = join(
    projectPath,
    'android',
    'app',
    'build',
    'outputs',
    'bundle',
    'release',
  );
  await mkdir(outputDirectory, { recursive: true });
  const runner: CommandRunner = {
    async run(command, args, options) {
      assert.equal(command, './gradlew');
      assert.deepEqual(args, ['bundleRelease']);
      assert.equal(options?.cwd, join(projectPath, 'android'));
      await writeFile(join(outputDirectory, 'app-release.aab'), 'aab');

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

  assert.match(aabPath, /app-release\.aab$/);
});
