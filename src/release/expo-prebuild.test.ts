import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import test from 'node:test';

import type { CommandRunner, CommandRunSettings } from '#src/command-runner';
import type { ChangeConfirmation } from '#src/confirm-change';
import { runDoctor, type DoctorCheck } from '#src/preflight/doctor';
import {
  createMissingNativeFolders,
  findNativeFolder,
  getExpoBinaryPath,
  type ExpoPrebuildSupport,
  type NativeFolderStatus,
} from '#src/release/expo-prebuild';
import { planUpload } from '#src/release/upload-plan';
import { uploadApp } from '#src/release/upload';
import type { LaunchSettings } from '#src/settings/launch-settings';

interface SentCommand {
  command: string;
  commandArguments: readonly string[];
  runSettings: CommandRunSettings | undefined;
}

interface RecordingRunner {
  runner: CommandRunner;
  sentCommands: SentCommand[];
}

interface AppFolderLayout {
  packageManifest: string | null;
  hasExpoBinary: boolean;
}

interface DetectionCase {
  name: string;
  layout: AppFolderLayout;
  prebuildSupport: ExpoPrebuildSupport;
  doctorStatus: DoctorCheck['status'];
  doctorDetail: RegExp;
}

const EXPO_MANIFEST = JSON.stringify({ dependencies: { expo: '~54.0.0' } });

const detectionCases: DetectionCase[] = [
  {
    name: 'an app without package.json is not Expo',
    layout: { packageManifest: null, hasExpoBinary: false },
    prebuildSupport: 'not-expo',
    doctorStatus: 'fail',
    doctorDetail: /does not exist\. Create the native project first\.$/,
  },
  {
    name: 'a dependency list that is not an object is not Expo',
    layout: { packageManifest: JSON.stringify({ dependencies: 'expo' }), hasExpoBinary: true },
    prebuildSupport: 'not-expo',
    doctorStatus: 'fail',
    doctorDetail: /Create the native project first/,
  },
  {
    name: 'expo hidden under __proto__ is not Expo',
    layout: { packageManifest: '{"dependencies":{"__proto__":{"expo":"1"}}}', hasExpoBinary: true },
    prebuildSupport: 'not-expo',
    doctorStatus: 'fail',
    doctorDetail: /Create the native project first/,
  },
  {
    name: 'expo only in peerDependencies is not Expo',
    layout: {
      packageManifest: JSON.stringify({ peerDependencies: { expo: '*' } }),
      hasExpoBinary: true,
    },
    prebuildSupport: 'not-expo',
    doctorStatus: 'fail',
    doctorDetail: /Create the native project first/,
  },
  {
    name: 'expo declared but not installed',
    layout: {
      packageManifest: JSON.stringify({ devDependencies: { expo: '~54.0.0' } }),
      hasExpoBinary: false,
    },
    prebuildSupport: 'expo-not-installed',
    doctorStatus: 'fail',
    doctorDetail: /Install the project dependencies first/,
  },
  {
    name: 'expo declared and installed',
    layout: { packageManifest: EXPO_MANIFEST, hasExpoBinary: true },
    prebuildSupport: 'ready',
    doctorStatus: 'warn',
    doctorDetail: /launch upload offers to run Expo prebuild to create it\.$/,
  },
];

for (const detectionCase of detectionCases) {
  test(`doctor and upload agree: ${detectionCase.name}`, async function agreeOnMissingFolder(): Promise<void> {
    const appProjectPath = await createAppFolder(detectionCase.layout);
    const nativeFolder = await findNativeFolder(appProjectPath, 'android');
    const projectCheck = await findAndroidProjectCheck(appProjectPath);
    const recordingRunner = createRecordingRunner();

    await createMissingNativeFolders(createAndroidSettings(appProjectPath), ['android'], {
      runner: recordingRunner.runner,
      yes: true,
    });

    const isPrebuildReady = detectionCase.prebuildSupport == 'ready';
    const expectedCommandCount = Number(isPrebuildReady);

    assert.equal(nativeFolder.folderStatus, 'missing');
    assert.equal(nativeFolder.prebuildSupport, detectionCase.prebuildSupport);
    assert.equal(projectCheck.status, detectionCase.doctorStatus);
    assert.match(projectCheck.detail, detectionCase.doctorDetail);
    assert.equal(recordingRunner.sentCommands.length, expectedCommandCount);
  });
}

test('a broken package.json fails loudly in both doctor and upload', async function brokenManifest(): Promise<void> {
  const appProjectPath = await createAppFolder({
    packageManifest: '{ broken',
    hasExpoBinary: true,
  });
  const projectCheck = await findAndroidProjectCheck(appProjectPath);

  assert.equal(projectCheck.status, 'fail');
  assert.match(projectCheck.detail, /package\.json/);
  await assert.rejects(findNativeFolder(appProjectPath, 'android'), /package\.json/);
  await assert.rejects(
    createMissingNativeFolders(createAndroidSettings(appProjectPath), ['android'], {
      runner: createRecordingRunner().runner,
      yes: true,
    }),
    /package\.json/,
  );
});

test('a native path that is a file is not a folder', async function nativePathIsFile(): Promise<void> {
  const appProjectPath = await createAppFolder({
    packageManifest: EXPO_MANIFEST,
    hasExpoBinary: true,
  });

  await writeFile(join(appProjectPath, 'android'), 'not a folder', 'utf8');

  const nativeFolder = await findNativeFolder(appProjectPath, 'android');
  const projectCheck = await findAndroidProjectCheck(appProjectPath);
  const expectedStatus: NativeFolderStatus = 'not-a-folder';

  assert.equal(nativeFolder.folderStatus, expectedStatus);
  assert.equal(nativeFolder.prebuildSupport, null);
  assert.equal(projectCheck.status, 'fail');
  assert.match(projectCheck.detail, /is not a folder\.$/);
});

test('an existing native folder passes the doctor and runs no prebuild', async function presentFolder(): Promise<void> {
  const appProjectPath = await createAppFolder({
    packageManifest: EXPO_MANIFEST,
    hasExpoBinary: true,
  });

  await mkdir(join(appProjectPath, 'android'));

  const projectCheck = await findAndroidProjectCheck(appProjectPath);
  const recordingRunner = createRecordingRunner();

  await createMissingNativeFolders(createAndroidSettings(appProjectPath), ['android'], {
    runner: recordingRunner.runner,
    yes: true,
  });

  assert.equal(projectCheck.status, 'ok');
  assert.equal(projectCheck.detail, join(appProjectPath, 'android'));
  assert.equal(recordingRunner.sentCommands.length, 0);
});

test("prebuild runs the app's own Expo with fixed arguments from an absolute path", async function runFromRelativePath(): Promise<void> {
  const appProjectPath = await createAppFolder({
    packageManifest: EXPO_MANIFEST,
    hasExpoBinary: true,
  });
  const relativeAppProjectPath = relative(process.cwd(), appProjectPath);
  const recordingRunner = createRecordingRunner();

  await createMissingNativeFolders(createAndroidSettings(relativeAppProjectPath), ['android'], {
    runner: recordingRunner.runner,
    yes: true,
  });

  assert.deepEqual(recordingRunner.sentCommands, [
    {
      command: getExpoBinaryPath(appProjectPath),
      commandArguments: ['prebuild', '--platform', 'android'],
      runSettings: { cwd: appProjectPath, stdin: '', timeLimitMs: 30 * 60 * 1000 },
    },
  ]);
});

test('a declined prompt runs no prebuild', async function declinePrebuild(): Promise<void> {
  const appProjectPath = await createAppFolder({
    packageManifest: EXPO_MANIFEST,
    hasExpoBinary: true,
  });
  const recordingRunner = createRecordingRunner();
  const askedMessages: string[] = [];

  await assert.rejects(
    createMissingNativeFolders(createAndroidSettings(appProjectPath), ['android'], {
      runner: recordingRunner.runner,
      yes: false,
      confirmation: createAnsweringConfirmation(askedMessages, [false]),
    }),
    { message: 'Cancelled.' },
  );

  assert.equal(recordingRunner.sentCommands.length, 0);
  assert.equal(askedMessages.length, 1);
  assert.match(askedMessages[0] ?? '', /Run Expo prebuild/);
  assert.match(askedMessages[0] ?? '', /Commit or stash your changes first\.$/);
});

test('one prompt covers both apps, and prebuild runs per platform in order', async function bothPlatforms(): Promise<void> {
  const appProjectPath = await createAppFolder({
    packageManifest: EXPO_MANIFEST,
    hasExpoBinary: true,
  });
  const recordingRunner = createRecordingRunner();
  const askedMessages: string[] = [];
  const settings: LaunchSettings = {
    ...createAndroidSettings(appProjectPath),
    ios: {
      name: 'Demo',
      bundleId: 'com.demo.app',
      version: '1.0.0',
      buildNumber: 1,
      scheme: 'Demo',
      projectPath: appProjectPath,
    },
  };

  await createMissingNativeFolders(settings, ['ios', 'android'], {
    runner: recordingRunner.runner,
    yes: false,
    confirmation: createAnsweringConfirmation(askedMessages, [true]),
  });

  const sentPlatforms = recordingRunner.sentCommands.map(function pickPlatform(sentCommand) {
    return sentCommand.commandArguments[2];
  });

  assert.equal(askedMessages.length, 1);
  assert.match(askedMessages[0] ?? '', /ios and .*android missing/);
  assert.deepEqual(sentPlatforms, ['ios', 'android']);
});

test('a failed prebuild stops the release even when it left a folder', async function failedPrebuild(): Promise<void> {
  const appProjectPath = await createAppFolder({
    packageManifest: EXPO_MANIFEST,
    hasExpoBinary: true,
  });
  const longErrorLines = Array.from(
    { length: 100 },
    function describeErrorLine(_unused, lineIndex) {
      return `line ${String(lineIndex)}`;
    },
  );
  const failingRunner: CommandRunner = {
    async run(_command, commandArguments, runSettings) {
      await mkdir(join(runSettings?.cwd ?? '', commandArguments[2] ?? ''));

      throw new Error(`expo ran longer than 200 ms and was stopped. ${longErrorLines.join('\n')}`);
    },
  };

  const prebuildFailure = await createMissingNativeFolders(
    createAndroidSettings(appProjectPath),
    ['android'],
    { runner: failingRunner, yes: true },
  ).then(
    function prebuildSucceeded() {
      return null;
    },
    function keepFailure(error: unknown) {
      return error;
    },
  );

  assert.ok(prebuildFailure instanceof Error);
  assert.match(prebuildFailure.message, /^Expo prebuild for android failed in /);
  assert.match(prebuildFailure.message, /\nexpo ran longer than 200 ms and was stopped\. line 0\n/);
  assert.match(prebuildFailure.message, /line 99\n/);
  assert.doesNotMatch(prebuildFailure.message, /line 59\n/);
  assert.match(prebuildFailure.message, /npx expo prebuild --clean --platform android yourself/);
});

test('a failed prebuild caps one very long error line', async function longErrorLine(): Promise<void> {
  const appProjectPath = await createAppFolder({
    packageManifest: EXPO_MANIFEST,
    hasExpoBinary: true,
  });
  const failingRunner: CommandRunner = {
    async run() {
      throw new Error(`expo exited 1. ${'x'.repeat(20_000)}`);
    },
  };

  const prebuildFailure = await createMissingNativeFolders(
    createAndroidSettings(appProjectPath),
    ['android'],
    { runner: failingRunner, yes: true },
  ).then(
    function prebuildSucceeded() {
      return null;
    },
    function keepFailure(error: unknown) {
      return error;
    },
  );

  assert.ok(prebuildFailure instanceof Error);
  assert.match(prebuildFailure.message, /\nexpo exited 1\. x+\n/);
  assert.ok(prebuildFailure.message.length < 5_000);
});

test('a prebuild that exits cleanly but makes no folder stops the release', async function noFolderMade(): Promise<void> {
  const appProjectPath = await createAppFolder({
    packageManifest: EXPO_MANIFEST,
    hasExpoBinary: true,
  });
  const silentRunner: CommandRunner = {
    async run() {
      return { stdout: '', stderr: '' };
    },
  };

  await assert.rejects(
    createMissingNativeFolders(createAndroidSettings(appProjectPath), ['android'], {
      runner: silentRunner,
      yes: true,
    }),
    {
      message: `Expo prebuild finished, but ${join(appProjectPath, 'android')} is still not a folder.`,
    },
  );
});

test('upload runs no prebuild when the doctor fails, and leaves package.json alone', async function doctorFailsFirst(): Promise<void> {
  const appProjectPath = await createAppFolder({
    packageManifest: EXPO_MANIFEST,
    hasExpoBinary: true,
  });
  const recordingRunner = createRecordingRunner();

  await assert.rejects(
    uploadApp({
      settings: createAndroidSettings(appProjectPath),
      platforms: ['android'],
      dependencies: {
        runner: recordingRunner.runner,
        yes: true,
        doctor: async function failDoctor(): Promise<DoctorCheck[]> {
          return [{ code: 'java', label: 'Java', status: 'fail', detail: 'java not found' }];
        },
      },
    }),
    /Preflight failed/,
  );

  assert.equal(recordingRunner.sentCommands.length, 0);
  assert.equal(await readFile(join(appProjectPath, 'package.json'), 'utf8'), EXPO_MANIFEST);
});

test('upload asks about prebuild before it asks to build and upload', async function prebuildBeforeBuild(): Promise<void> {
  const appProjectPath = await createAppFolder({
    packageManifest: EXPO_MANIFEST,
    hasExpoBinary: true,
  });
  const recordingRunner = createRecordingRunner();
  const askedMessages: string[] = [];

  await assert.rejects(
    uploadApp({
      settings: createAndroidSettings(appProjectPath),
      platforms: ['android'],
      dependencies: {
        runner: recordingRunner.runner,
        confirmation: createAnsweringConfirmation(askedMessages, [true, false]),
        doctor: async function passDoctor(): Promise<DoctorCheck[]> {
          return [];
        },
      },
    }),
    { message: 'Cancelled.' },
  );

  assert.equal(askedMessages.length, 2);
  assert.match(askedMessages[0] ?? '', /Run Expo prebuild/);
  assert.equal(askedMessages[1], 'Build and upload this release?');
  assert.equal(recordingRunner.sentCommands.length, 1);
});

test('the upload plan lists the prebuild step first and runs nothing', async function planPrebuild(): Promise<void> {
  const appProjectPath = await createAppFolder({
    packageManifest: EXPO_MANIFEST,
    hasExpoBinary: true,
  });
  const uploadPlan = await planUpload(createAndroidSettings(appProjectPath), ['android'], {
    doctor: async function passDoctor(): Promise<DoctorCheck[]> {
      return [];
    },
    liveReader: async function readNoLiveStatus() {
      return { ios: null, android: null, androidTracks: null };
    },
    buildNumberReader: async function findBuildNumbers() {
      return { ios: null, android: 5 };
    },
  });
  const plannedSteps = uploadPlan.steps.map(function pickStepName(uploadStep) {
    return uploadStep.step;
  });

  assert.deepEqual(plannedSteps, [
    'Create native project',
    'Build AAB',
    'Upload bundle',
    'Commit release',
  ]);
  assert.equal(await readFile(join(appProjectPath, 'package.json'), 'utf8'), EXPO_MANIFEST);
});

async function createAppFolder(layout: AppFolderLayout): Promise<string> {
  const appProjectPath = await mkdtemp(join(tmpdir(), 'launch-prebuild-'));
  const packageManifest = layout.packageManifest;
  const hasPackageManifest = packageManifest != null;

  if (hasPackageManifest) {
    await writeFile(join(appProjectPath, 'package.json'), packageManifest, 'utf8');
  }

  if (layout.hasExpoBinary) {
    await mkdir(join(appProjectPath, 'node_modules', '.bin'), { recursive: true });
    await writeFile(getExpoBinaryPath(appProjectPath), '#!/bin/sh\n', 'utf8');
  }

  return appProjectPath;
}

function createAndroidSettings(appProjectPath: string): LaunchSettings {
  return {
    name: 'Demo',
    projectPath: appProjectPath,
    android: {
      name: 'Demo',
      packageName: 'com.demo.app',
      version: '1.0.0',
      versionCode: 1,
      track: 'internal',
      projectPath: appProjectPath,
    },
  };
}

/** Records each command and, like Expo, creates the folder named by --platform. */
function createRecordingRunner(): RecordingRunner {
  const sentCommands: SentCommand[] = [];
  const runner: CommandRunner = {
    async run(command, commandArguments, runSettings) {
      sentCommands.push({ command, commandArguments, runSettings });
      await mkdir(join(runSettings?.cwd ?? '', commandArguments[2] ?? ''));

      return { stdout: '', stderr: '' };
    },
  };

  return { runner, sentCommands };
}

function createAnsweringConfirmation(
  askedMessages: string[],
  answers: boolean[],
): ChangeConfirmation {
  return {
    async confirm(message) {
      askedMessages.push(message);

      return answers[askedMessages.length - 1] ?? false;
    },
  };
}

async function findAndroidProjectCheck(appProjectPath: string): Promise<DoctorCheck> {
  const checks = await runDoctor(createAndroidSettings(appProjectPath), {
    runner: {
      async run() {
        return { stdout: '', stderr: 'openjdk version "21"' };
      },
    },
    async loadServiceAccountKey() {
      throw new Error('No Play key in this test.');
    },
  });
  const projectCheck = checks.find(function isAndroidProjectCheck(check) {
    return check.code == 'android.project';
  });
  const hasProjectCheck = projectCheck != null;

  if (!hasProjectCheck) {
    throw new Error('The doctor did not check the Android project.');
  }

  return projectCheck;
}
