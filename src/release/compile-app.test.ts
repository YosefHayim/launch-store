import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { compileAndroid, findAndroidMappingFile } from '#src/release/compile-android';
import { compileIos } from '#src/release/compile-ios';
import type { CommandRunner } from '#src/command-runner';
import type { AndroidAppSettings } from '#src/settings/android-app';
import type { IosAppSettings } from '#src/settings/ios-app';

const signing = {
  bundleIdId: 'bundle-1',
  certificateId: 'cert-1',
  certificateName: 'Demo Distribution',
  profileName: 'Demo App Store',
  teamId: 'TEAM1',
  identityAccount: 'ios:com.demo.app:identity',
};

/** A fake xcodebuild and plutil: the archive gets an app, and plutil answers from plistKeys. */
function createXcodeRunner(commands: string[][], plistKeys: Record<string, string>): CommandRunner {
  return {
    async run(command, commandArguments) {
      commands.push([command, ...commandArguments]);

      const isPlistRead = command == 'plutil' && commandArguments[0] == '-extract';

      if (isPlistRead) {
        return { stdout: plistKeys[commandArguments[1] ?? ''] ?? '', stderr: '' };
      }

      const isArchive = commandArguments.includes('archive');

      if (isArchive) {
        // The archive path follows the -archivePath flag name.
        const archivePath = commandArguments[commandArguments.indexOf('-archivePath') + 1] ?? '';
        await mkdir(join(archivePath, 'Products', 'Applications', 'Demo.app'), { recursive: true });
      }

      const isIpaExport = commandArguments.includes('-exportArchive');

      if (isIpaExport) {
        // The output path follows the -exportPath flag name.
        const exportPath = commandArguments[commandArguments.indexOf('-exportPath') + 1] ?? '';
        await writeFile(join(exportPath, 'Demo.ipa'), 'ipa');
      }

      return { stdout: '', stderr: '' };
    },
  };
}

async function createIosProject(prefix: string): Promise<string> {
  const projectPath = await mkdtemp(join(tmpdir(), prefix));

  await mkdir(join(projectPath, 'ios', 'Demo.xcodeproj'), { recursive: true });

  return projectPath;
}

function createIosApp(projectPath: string): IosAppSettings {
  return {
    name: 'Demo',
    bundleId: 'com.demo.app',
    version: '1.2.0',
    buildNumber: 1,
    scheme: 'Demo',
    projectPath,
  };
}

test('compileIos archives with the build number, exports, and returns the IPA', async function buildIos(): Promise<void> {
  const projectPath = await createIosProject('launch-ios-');
  const commands: string[][] = [];
  const runner = createXcodeRunner(commands, { CFBundleVersion: '7' });
  const ipaPath = await compileIos({
    app: createIosApp(projectPath),
    buildNumber: 7,
    signing,
    runner,
  });
  const archiveCommand = commands.find(function isArchive(command) {
    return command.includes('archive');
  });
  const exportCommand = commands.find(function isExport(command) {
    return command.includes('-exportOptionsPlist');
  });
  // The plist path follows the -exportOptionsPlist flag name.
  const plistPath = exportCommand?.[exportCommand.indexOf('-exportOptionsPlist') + 1] ?? '';

  assert.ok(ipaPath.endsWith('Demo.ipa'));
  assert.equal(commands[0]?.[2], 'Demo.xcodeproj');
  assert.ok(archiveCommand?.includes('MARKETING_VERSION=1.2.0'));
  assert.ok(archiveCommand?.includes('CURRENT_PROJECT_VERSION=7'));
  assert.ok((await readFile(plistPath, 'utf8')).includes('<string>TEAM1</string>'));
});

test('compileIos writes the numbers into an Info.plist that does not refer to build settings', async function stampPlist(): Promise<void> {
  const projectPath = await createIosProject('launch-ios-plist-');
  const plistPath = join(projectPath, 'ios', 'Demo', 'Info.plist');
  const commands: string[][] = [];
  const runner = createXcodeRunner(commands, {
    CFBundleShortVersionString: '$(MARKETING_VERSION)',
    CFBundleVersion: '7',
  });

  await mkdir(join(projectPath, 'ios', 'Demo'), { recursive: true });
  await writeFile(plistPath, '<plist/>');
  await compileIos({ app: createIosApp(projectPath), buildNumber: 7, signing, runner });

  const filteringPlistReplacements = commands.filter(function isPlistReplacement(command) {
    return command[1] == '-replace';
  });

  assert.deepEqual(filteringPlistReplacements, [
    ['plutil', '-replace', 'CFBundleVersion', '-string', '7', plistPath],
  ]);
});

test('compileIos fails before export when the archive has another build number', async function archiveMismatch(): Promise<void> {
  const projectPath = await createIosProject('launch-ios-mismatch-');
  const commands: string[][] = [];
  const runner = createXcodeRunner(commands, { CFBundleVersion: '1' });

  await assert.rejects(
    compileIos({ app: createIosApp(projectPath), buildNumber: 7, signing, runner }),
    {
      message: /archive has build number 1, not 7/,
    },
  );

  const hasExported = commands.some(function isExport(command) {
    return command.includes('-exportArchive');
  });

  assert.equal(hasExported, false);
});

test('an iOS build left from before the app was renamed is never picked for upload', async function ignoreOldBuild(): Promise<void> {
  const projectPath = await createIosProject('launch-ios-renamed-');
  const ipaFolder = join(projectPath, 'build', 'ios');
  const androidBuildPath = join(projectPath, 'build', 'android.aab');
  const runner = createXcodeRunner([], { CFBundleVersion: '7' });

  await mkdir(ipaFolder, { recursive: true });
  // This name sorts before Demo.ipa, so the first .ipa in the folder would be the old one.
  await writeFile(join(ipaFolder, 'AncientDemo.ipa'), 'old ipa');
  await writeFile(androidBuildPath, 'aab');

  const ipaPath = await compileIos({
    app: createIosApp(projectPath),
    buildNumber: 7,
    signing,
    runner,
  });

  assert.equal(ipaPath, join(ipaFolder, 'Demo.ipa'));
  // Only build/ios is launch's own folder, so its neighbours stay.
  assert.equal(await readFile(androidBuildPath, 'utf8'), 'aab');
});

test('a failed iOS archive keeps the last exported build', async function keepLastBuild(): Promise<void> {
  const projectPath = await createIosProject('launch-ios-failed-');
  const lastIpaPath = join(projectPath, 'build', 'ios', 'Demo.ipa');
  const failingRunner: CommandRunner = {
    async run() {
      throw new Error('xcodebuild exited 65.');
    },
  };

  await mkdir(join(projectPath, 'build', 'ios'), { recursive: true });
  await writeFile(lastIpaPath, 'last ipa');

  await assert.rejects(
    compileIos({
      app: createIosApp(projectPath),
      buildNumber: 7,
      signing,
      runner: failingRunner,
    }),
    { message: 'xcodebuild exited 65.' },
  );
  assert.equal(await readFile(lastIpaPath, 'utf8'), 'last ipa');
});

const GROOVY_DEFAULT_CONFIG = `android {
    defaultConfig {
        applicationId 'com.demo.app'
        versionCode 1
        versionName "1.0.0"
    }
}
`;

async function createAndroidProject(
  prefix: string,
  gradleFile: string,
  gradleScript: string,
): Promise<string> {
  const projectPath = await mkdtemp(join(tmpdir(), prefix));
  const appDirectory = join(projectPath, 'android', 'app');

  await mkdir(join(appDirectory, 'build', 'outputs', 'bundle', 'release'), { recursive: true });
  await writeFile(join(appDirectory, gradleFile), gradleScript);

  return projectPath;
}

function createAndroidApp(projectPath: string): AndroidAppSettings {
  return {
    name: 'Demo',
    packageName: 'com.demo.app',
    version: '1.2.0',
    versionCode: 1,
    track: 'internal',
    projectPath,
  };
}

const gradleRunner: CommandRunner = {
  async run(_command, _commandArguments, runSettings) {
    const bundleFolder = join(
      runSettings?.cwd ?? '',
      'app',
      'build',
      'outputs',
      'bundle',
      'release',
    );

    await writeFile(join(bundleFolder, 'app-release.aab'), 'aab');

    return { stdout: '', stderr: '' };
  },
};

test('compileAndroid stamps a Groovy build.gradle before the build', async function stampGroovy(): Promise<void> {
  const projectPath = await createAndroidProject(
    'launch-groovy-',
    'build.gradle',
    GROOVY_DEFAULT_CONFIG,
  );

  await compileAndroid({
    app: createAndroidApp(projectPath),
    versionCode: 42,
    runner: gradleRunner,
  });

  const stampedScript = await readFile(join(projectPath, 'android', 'app', 'build.gradle'), 'utf8');

  assert.ok(stampedScript.includes('        versionCode 42\n'));
  assert.ok(stampedScript.includes('        versionName "1.2.0"\n'));
  assert.ok(stampedScript.includes("applicationId 'com.demo.app'"));
});

test('compileAndroid stamps a Kotlin build.gradle.kts', async function stampKotlin(): Promise<void> {
  const kotlinScript =
    'android {\n  defaultConfig {\n    versionCode = 3\n    versionName = "0.9"\n  }\n}\n';
  const projectPath = await createAndroidProject('launch-kts-', 'build.gradle.kts', kotlinScript);

  await compileAndroid({
    app: createAndroidApp(projectPath),
    versionCode: 42,
    runner: gradleRunner,
  });

  const stampedScript = await readFile(
    join(projectPath, 'android', 'app', 'build.gradle.kts'),
    'utf8',
  );

  assert.equal(
    stampedScript,
    'android {\n  defaultConfig {\n    versionCode = 42\n    versionName = "1.2.0"\n  }\n}\n',
  );
});

test('a new version replaces only the version, not the comments and lines around it', async function keepGradleLayout(): Promise<void> {
  const projectPath = await createAndroidProject(
    'launch-gradle-layout-',
    'build.gradle',
    [
      '// versionCode 1',
      'def versionCodeOffset = 5',
      '\tversionCode=3 // raised by launch',
      "\tversionName   '0.9-beta' // shown in Play\r",
      '  versionCode 7',
      '  versionName "7.0"',
      '',
    ].join('\n'),
  );

  await compileAndroid({
    app: createAndroidApp(projectPath),
    versionCode: 42,
    runner: gradleRunner,
  });

  const stampedScript = await readFile(join(projectPath, 'android', 'app', 'build.gradle'), 'utf8');

  assert.deepEqual(stampedScript.split('\n'), [
    '// versionCode 1',
    'def versionCodeOffset = 5',
    '\tversionCode=42 // raised by launch',
    '\tversionName   "1.2.0" // shown in Play\r',
    '  versionCode 7',
    '  versionName "7.0"',
    '',
  ]);
});

test('a version that Gradle works out by itself is refused, not overwritten', async function refuseComputedVersion(): Promise<void> {
  const projectPath = await createAndroidProject(
    'launch-gradle-computed-',
    'build.gradle',
    'versionCode getVersionCode()\nversionName "1.0"\n',
  );

  await assert.rejects(
    compileAndroid({
      app: createAndroidApp(projectPath),
      versionCode: 42,
      runner: gradleRunner,
    }),
    function isMissingVersionError(error) {
      return (
        error instanceof Error &&
        error.message.endsWith(
          'needs written versionCode and versionName lines for launch to stamp.',
        )
      );
    },
  );
});

test('compileAndroid fails before Gradle when build.gradle has no version lines', async function missingVersionLines(): Promise<void> {
  const projectPath = await createAndroidProject(
    'launch-no-version-',
    'build.gradle',
    'android {}\n',
  );
  let hasRunGradle = false;
  const runner: CommandRunner = {
    async run() {
      hasRunGradle = true;

      return { stdout: '', stderr: '' };
    },
  };

  await assert.rejects(
    compileAndroid({ app: createAndroidApp(projectPath), versionCode: 42, runner }),
    {
      message: /needs written versionCode and versionName lines/,
    },
  );
  assert.equal(hasRunGradle, false);
});

test('compileAndroid runs Gradle and returns the AAB', async function buildAndroid(): Promise<void> {
  const projectPath = await createAndroidProject(
    'launch-android-',
    'build.gradle',
    GROOVY_DEFAULT_CONFIG,
  );
  const ipaFolder = join(projectPath, 'android', 'app', 'build', 'outputs', 'bundle', 'release');
  const runner: CommandRunner = {
    async run(command, commandArguments, runSettings) {
      assert.equal(command, './gradlew');
      assert.deepEqual(commandArguments, ['bundleRelease']);
      assert.equal(runSettings?.cwd, join(projectPath, 'android'));
      await writeFile(join(ipaFolder, 'app-release.aab'), 'aab');

      return { stdout: '', stderr: '' };
    },
  };
  const aabPath = await compileAndroid({
    app: createAndroidApp(projectPath),
    versionCode: 1,
    runner,
  });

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
  const projectPath = await createAndroidProject(
    'launch-android-',
    'build.gradle',
    GROOVY_DEFAULT_CONFIG,
  );
  const bundleFolder = join(projectPath, 'android', 'app', 'build', 'outputs', 'bundle', 'release');
  const gradleCalls: {
    command: string;
    commandArguments: readonly string[];
    environment: NodeJS.ProcessEnv;
  }[] = [];
  let keystorePath = '';
  let keystoreDuringBuild = '';

  const runner: CommandRunner = {
    async run(command, commandArguments, runSettings) {
      gradleCalls.push({ command, commandArguments, environment: runSettings?.environment ?? {} });
      const storeFileFlag = '-Pandroid.injected.signing.store.file=';
      const storeFileArgument = commandArguments.find(function isStoreFileArgument(argument) {
        return argument.startsWith(storeFileFlag);
      });
      assert.ok(storeFileArgument);
      keystorePath = storeFileArgument.slice(storeFileFlag.length);
      keystoreDuringBuild = await readFile(keystorePath, 'utf8');
      await writeFile(join(bundleFolder, 'app-release.aab'), 'aab');

      return { stdout: '', stderr: '' };
    },
  };

  await compileAndroid({
    app: createAndroidApp(projectPath),
    versionCode: 1,
    runner,
    uploadKeystore: {
      keystore: Buffer.from('keystore-file').toString('base64'),
      storePassword: 'store-password',
      keyAlias: 'upload',
      keyPassword: 'key-password',
    },
  });

  const gradleCall = gradleCalls[0];

  // dash, the /bin/sh on Ubuntu, drops the dotted password variables that bash keeps.
  assert.equal(gradleCall?.command, 'bash');
  assert.deepEqual(gradleCall?.commandArguments, [
    './gradlew',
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
