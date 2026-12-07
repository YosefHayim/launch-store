import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { compileAndroid, compileIos, findAndroidMappingFile } from '#src/release/compile-app';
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

test('findAndroidMappingFile returns the R8 mapping file when the build made one', async function findMapping(): Promise<void> {
  const projectPath = await mkdtemp(join(tmpdir(), 'launch-mapping-'));
  const mappingFolder = join(
    projectPath,
    'android',
    'app',
    'build',
    'outputs',
    'mapping',
    'release',
  );
  await mkdir(mappingFolder, { recursive: true });
  await writeFile(join(mappingFolder, 'mapping.txt'), 'com.demo.Main -> a:');
  const app = {
    name: 'Demo',
    packageName: 'com.demo.app',
    version: '1.0.0',
    versionCode: 1,
    track: 'internal',
    projectPath,
  };

  assert.equal(await findAndroidMappingFile(app), join(mappingFolder, 'mapping.txt'));
});

test('findAndroidMappingFile returns null when minifying is off', async function missingMapping(): Promise<void> {
  const projectPath = await mkdtemp(join(tmpdir(), 'launch-no-mapping-'));
  const app = {
    name: 'Demo',
    packageName: 'com.demo.app',
    version: '1.0.0',
    versionCode: 1,
    track: 'internal',
    projectPath,
  };

  assert.equal(await findAndroidMappingFile(app), null);
});

test('compileAndroid signs with the upload keystore and keeps its passwords off the command line', async function buildSignedAndroid(): Promise<void> {
  const projectPath = await mkdtemp(join(tmpdir(), 'launch-android-'));
  const bundleFolder = join(projectPath, 'android', 'app', 'build', 'outputs', 'bundle', 'release');
  const gradleCalls: { commandArguments: readonly string[]; environment: NodeJS.ProcessEnv }[] = [];
  let keystorePath = '';
  let keystoreDuringBuild = '';

  await mkdir(bundleFolder, { recursive: true });

  const runner: CommandRunner = {
    async run(_command, commandArguments, runSettings) {
      gradleCalls.push({ commandArguments, environment: runSettings?.environment ?? {} });
      // The keystore path follows the store.file property name.
      keystorePath =
        commandArguments[1]?.replace('-Pandroid.injected.signing.store.file=', '') ?? '';
      keystoreDuringBuild = await readFile(keystorePath, 'utf8');
      await writeFile(join(bundleFolder, 'app-release.aab'), 'aab');

      return { stdout: '', stderr: '' };
    },
  };

  await compileAndroid(
    {
      name: 'Demo',
      packageName: 'com.demo.app',
      version: '1.0.0',
      versionCode: 1,
      track: 'internal',
      projectPath,
    },
    runner,
    {
      keystore: Buffer.from('keystore-file').toString('base64'),
      storePassword: 'store-password',
      keyAlias: 'upload',
      keyPassword: 'key-password',
    },
  );

  const gradleCall = gradleCalls[0];

  assert.deepEqual(gradleCall?.commandArguments, [
    'bundleRelease',
    `-Pandroid.injected.signing.store.file=${keystorePath}`,
    '-Pandroid.injected.signing.key.alias=upload',
  ]);
  assert.deepEqual(gradleCall?.environment, {
    'ORG_GRADLE_PROJECT_android.injected.signing.store.password': 'store-password',
    'ORG_GRADLE_PROJECT_android.injected.signing.key.password': 'key-password',
  });
  assert.equal(keystoreDuringBuild, 'keystore-file');
  await assert.rejects(access(keystorePath), { code: 'ENOENT' });
});
