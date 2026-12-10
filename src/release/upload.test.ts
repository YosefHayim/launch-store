import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';

import type { AppleDocument, AppleReleaseClient } from '#src/apple/client';
import { SECURITY_TOOL_PATH, type KeychainRunner } from '#src/keychain';
import { buildApp, planBuild } from '#src/release/build';
import { uploadApp, type UploadRequest } from '#src/release/upload';
import { loadLaunchHistory } from '#src/release/launch-history';
import type { CommandRunner } from '#src/command-runner';
import type { LaunchSettings } from '#src/settings/launch-settings';

test('upload stamps the next App Store Connect build number and uploads to TestFlight without review', function uploadIos(t) {
  return runIosRelease(t, 'upload');
});

test('build signs an IPA without contacting upload endpoints or replacing the last upload', function buildIos(t) {
  return runIosRelease(t, 'build');
});

test('an iOS upload failure stops the release before building Android', function stopAfterFailedUpload(t) {
  return runIosRelease(t, 'upload', true);
});

async function runIosRelease(
  t: TestContext,
  operation: 'build' | 'upload',
  failUpload = false,
): Promise<void> {
  const projectPath = await mkdtemp(join(tmpdir(), 'launch-upload-'));
  t.after(() => rm(projectPath, { recursive: true, force: true }));
  await mkdir(join(projectPath, 'ios', 'Demo.xcodeproj'), { recursive: true });
  await mkdir(join(projectPath, '.launch'), { recursive: true });
  await writeFile(
    join(projectPath, '.launch', 'state.json'),
    JSON.stringify({
      signing: {
        ios: {
          bundleIdId: 'bundle-1',
          certificateId: 'cert-1',
          certificateName: 'Demo Distribution',
          profileName: 'Demo App Store',
          teamId: 'TEAM1',
          identityAccount: 'ios:com.demo.app:identity',
        },
      },
      lastUpload: { at: '2026-01-01T00:00:00.000Z', results: [] },
    }),
    'utf8',
  );
  let reviewed = false;
  const appleClient: AppleReleaseClient = {
    async findApp() {
      return { id: 'app-1', attributes: {} };
    },
    async request(method: string, path: string): Promise<AppleDocument> {
      if (operation == 'build') {
        assert.equal(method, 'GET');
      }
      const isBuildListRead = path.startsWith('/builds?');

      if (isBuildListRead) {
        return { data: [{ type: 'builds', id: 'build-41', attributes: { version: '41' } }] };
      }

      switch (path) {
        case '/buildUploads':
          if (failUpload) {
            throw new Error('TestFlight upload failed.');
          }
          return { data: { id: 'upload-1', attributes: {} } };
        case '/buildUploadFiles':
          return {
            data: {
              id: 'file-1',
              attributes: {
                uploadOperations: [
                  {
                    url: 'https://upload.example/ipa',
                    method: 'PUT',
                    offset: 0,
                    length: 3,
                    requestHeaders: [],
                  },
                ],
              },
            },
          };
        default:
          return { data: [] };
      }
    },
    async findBuild() {
      assert.equal(operation, 'upload');
      return { id: 'build-1', attributes: { processingState: 'VALID' } };
    },
    async getPhasedRelease() {
      return null;
    },
    async createPhasedRelease() {
      return { id: 'phased-1', state: 'INACTIVE' };
    },
    async updatePhasedRelease() {
      return { id: 'phased-1', state: 'ACTIVE' };
    },
    async getStoreStatus(appId, version) {
      return {
        appId,
        version,
        appStoreState: null,
        releaseType: null,
        buildNumber: null,
        buildProcessingState: null,
        reviewState: null,
        phasedReleaseState: null,
      };
    },
    async ensureVersion() {
      return 'version-1';
    },
    async submitForReview() {
      reviewed = true;

      return 'submission-1';
    },
    async findOrCreateBundleId() {
      return 'bundle-1';
    },
    async createCertificate() {
      return { id: 'cert-1', content: '' };
    },
    async createProfile() {
      return { id: 'profile-1', content: '' };
    },
    async findEditableVersion() {
      return null;
    },
  };
  const commands: string[][] = [];
  const runner: CommandRunner = {
    async run(command, commandArguments) {
      commands.push([command, ...commandArguments]);

      const isPlistRead = command == 'plutil' && commandArguments[0] == '-extract';

      if (isPlistRead) {
        return { stdout: '42', stderr: '' };
      }

      const isArchive = command == 'xcodebuild' && commandArguments.includes('archive');

      if (isArchive) {
        // The archive path follows the -archivePath flag name.
        const archivePath = commandArguments[commandArguments.indexOf('-archivePath') + 1] ?? '';
        await mkdir(join(archivePath, 'Products', 'Applications', 'Demo.app'), { recursive: true });
      }

      const isIpaExport = command == 'xcodebuild' && commandArguments.includes('-exportArchive');

      if (isIpaExport) {
        // The output path follows the -exportPath flag name.
        const exportPath = commandArguments[commandArguments.indexOf('-exportPath') + 1] ?? '';
        await writeFile(join(exportPath, 'Demo.ipa'), 'ipa');
      }

      return { stdout: '', stderr: '' };
    },
  };
  const secrets: KeychainRunner = {
    async run(command, commandArguments) {
      assert.equal(command, SECURITY_TOOL_PATH);
      // The first arg selects the keychain action.
      assert.equal(commandArguments[0], 'find-generic-password');

      return { stdout: `b64:${Buffer.from('stored-p12').toString('base64')}\n`, stderr: '' };
    },
  };
  const settings: LaunchSettings = {
    name: 'Demo',
    projectPath,
    ios: {
      name: 'Demo',
      bundleId: 'com.demo.app',
      version: '1.0.0',
      buildNumber: 1,
      scheme: 'Demo',
      projectPath,
    },
  };
  if (failUpload) {
    await mkdir(join(projectPath, 'android'));
    settings.android = {
      name: 'Demo',
      packageName: 'com.demo.app',
      version: '1.0.0',
      versionCode: 1,
      track: 'internal',
      projectPath,
    };
  }
  const release = operation == 'build' ? buildApp : uploadApp;
  const request: UploadRequest = {
    settings,
    platforms: failUpload ? ['ios', 'android'] : ['ios'],
    dependencies: {
      yes: true,
      runner,
      secrets,
      appleClient,
      appleCredentials: { keyId: 'KEY', issuerId: 'ISSUER', privateKey: 'unused' },
      doctor: async function skipDoctor(): Promise<[]> {
        return [];
      },
      loadServiceAccountKey: () => assert.fail('Started the Android build before iOS finished.'),
      upload: {
        fetchImpl: async function fakeFetch(): Promise<Response> {
          assert.equal(operation, 'upload');
          return new Response(null, { status: 200 });
        },
        pollAttempts: 1,
      },
    },
  };
  if (failUpload) {
    await assert.rejects(release(request), { message: 'TestFlight upload failed.' });
    return;
  }
  const reports = await release(request);

  const archiveCommand = commands.find(function isArchive(command) {
    return command.includes('archive');
  });

  assert.equal(reports.length, 1);
  // App Store Connect has build 41, so the archive is stamped with the next number.
  assert.ok(archiveCommand?.includes('CURRENT_PROJECT_VERSION=42'));
  assert.equal(reports[0]?.platform, 'ios');
  assert.equal(reports[0]?.uploaded, operation == 'upload');
  assert.equal(reports[0]?.submitted, false);
  assert.equal(reviewed, false);
  if (operation == 'build') {
    assert.deepEqual((await loadLaunchHistory(projectPath)).lastUpload, {
      at: '2026-01-01T00:00:00.000Z',
      results: [],
    });
  }
}

test('build and preview check only Android and never publish its AAB', async function buildAndroid(t) {
  const projectPath = await mkdtemp(join(tmpdir(), 'launch-build-android-'));
  t.after(() => rm(projectPath, { recursive: true, force: true }));
  const android = join(projectPath, 'android');
  const gradleFile = join(android, 'app', 'build.gradle');
  const bundleFolder = join(android, 'app', 'build', 'outputs', 'bundle', 'release');
  await mkdir(bundleFolder, { recursive: true });
  await writeFile(gradleFile, 'versionCode 1\nversionName "0.1.0"\n');
  const app = { name: 'Demo', projectPath, version: '1.0.0' };
  const settings: LaunchSettings = {
    ...app,
    appVersionSource: 'local',
    android: { ...app, packageName: 'com.demo.app', versionCode: 42, track: 'internal' },
    ios: { ...app, bundleId: 'com.demo.app', buildNumber: 1, scheme: 'Demo' },
  };
  const doctor = async (selected: LaunchSettings) => {
    assert.equal(selected.ios, undefined);
    assert.equal(selected.android, settings.android);
    return [];
  };

  const plan = await planBuild(settings, ['android'], {
    doctor,
    buildNumberReader: async (selected) => {
      assert.equal(selected.ios, undefined);
      return { ios: null, android: 42 };
    },
  });
  assert.deepEqual(plan.live, { ios: null, android: null, androidTracks: null });
  assert.deepEqual(
    plan.steps.map(({ step }) => step),
    ['Build AAB'],
  );
  assert.match(await readFile(gradleFile, 'utf8'), /versionCode 1\b/);

  const artifact = join(bundleFolder, 'Demo.aab');
  const reports = await buildApp({
    settings,
    platforms: ['android'],
    dependencies: {
      yes: true,
      doctor,
      loadServiceAccountKey: async () => '{}',
      createPlayEditClient: () => ({
        get edits(): never {
          return assert.fail('Build with a local version code opened a Play edit.');
        },
      }),
      secrets: {
        async run() {
          return {
            stderr: '',
            stdout: JSON.stringify({
              keystore: Buffer.from('keystore-fixture').toString('base64'),
              storePassword: 'store-password',
              keyPassword: 'key-password',
              keyAlias: 'upload',
            }),
          };
        },
      },
      runner: {
        async run(_command, args, options) {
          assert.ok(args.includes('bundleRelease'));
          assert.equal(
            options?.environment?.['ORG_GRADLE_PROJECT_android.injected.signing.store.password'],
            'store-password',
          );
          await writeFile(artifact, 'aab');
          return { stdout: '', stderr: '' };
        },
      },
    },
  });
  assert.equal(reports[0]?.artifact, artifact);
  assert.equal(reports[0]?.uploaded, false);
  assert.match(await readFile(gradleFile, 'utf8'), /versionCode 42\b/);
  assert.deepEqual(await loadLaunchHistory(projectPath), {});
});

test('upload asks once and stops before side effects when approval is declined', async function decline(): Promise<void> {
  const projectPath = await mkdtemp(join(tmpdir(), 'launch-decline-'));
  let prompts = 0;
  let commands = 0;
  await assert.rejects(
    function declinedUpload() {
      return uploadApp({
        settings: { name: 'Demo', projectPath },
        platforms: [],
        dependencies: {
          runner: {
            async run() {
              commands += 1;

              return { stdout: '', stderr: '' };
            },
          },
          confirmation: {
            async confirm() {
              prompts += 1;

              return false;
            },
          },
          doctor: async function skipDoctor(): Promise<[]> {
            return [];
          },
        },
      });
    },
    { message: 'Cancelled.' },
  );

  assert.equal(prompts, 1);
  assert.equal(commands, 0);
});

test('upload --yes bypasses an injected confirmation handler', async function skipApproval(): Promise<void> {
  const projectPath = await mkdtemp(join(tmpdir(), 'launch-yes-'));
  const uploadReports = await uploadApp({
    settings: { name: 'Demo', projectPath },
    platforms: [],
    dependencies: {
      yes: true,
      confirmation: {
        async confirm() {
          throw new Error('The confirmation prompt must not run with --yes.');
        },
      },
      doctor: async function skipDoctor(): Promise<[]> {
        return [];
      },
    },
  });

  assert.deepEqual(uploadReports, []);
});
