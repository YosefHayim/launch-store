import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import type { AppleDocument } from '#src/apple/documents';
import type { AppleReleaseClient } from '#src/apple/client';
import { SECURITY_TOOL_PATH, type KeychainRunner } from '#src/keychain';
import { planUpload } from '#src/release/upload-plan';
import { uploadApp } from '#src/release/upload';
import type { CommandRunner } from '#src/command-runner';
import type { DoctorCheck } from '#src/preflight/doctor';
import type { LaunchSettings } from '#src/settings/launch-settings';

for (const selectedPlatform of ['ios', 'android'] as const) {
  test(`an upload and preview for ${selectedPlatform} never check the other configured app`, async function scopedPreflight(t): Promise<void> {
    const projectPath = await mkdtemp(join(tmpdir(), 'launch-platform-'));
    t.after(function cleanProject() {
      return rm(projectPath, { recursive: true, force: true });
    });
    await mkdir(join(projectPath, 'ios'));
    await mkdir(join(projectPath, 'android'));
    const app = { name: 'Demo', projectPath, version: '1.0.0' };
    const ios = { ...app, bundleId: 'com.demo.app', buildNumber: 1, scheme: 'Demo' };
    const android = { ...app, packageName: 'com.demo.app', track: 'internal', versionCode: 1 };
    const settings: LaunchSettings = { ...app, ios, android };

    function assertOnlySelectedApp(checkedSettings: LaunchSettings): void {
      const isIosSelected = selectedPlatform == 'ios';

      if (isIosSelected) {
        assert.deepEqual(checkedSettings.ios, ios);
        assert.equal(checkedSettings.android, undefined);
        return;
      }

      assert.equal(checkedSettings.ios, undefined);
      assert.deepEqual(checkedSettings.android, android);
    }

    async function runScopedDoctor(checkedSettings: LaunchSettings): Promise<DoctorCheck[]> {
      assertOnlySelectedApp(checkedSettings);
      return [];
    }

    const plan = await planUpload(settings, [selectedPlatform], {
      doctor: runScopedDoctor,
      async liveReader(checkedSettings) {
        assertOnlySelectedApp(checkedSettings);
        return { ios: null, android: null, androidTracks: null };
      },
      async buildNumberReader(checkedSettings) {
        assertOnlySelectedApp(checkedSettings);
        return { ios: 2, android: 2 };
      },
    });
    const isEveryStepForSelectedPlatform = plan.steps.every(function isSelectedPlatformStep(step) {
      return step.platform == selectedPlatform;
    });

    assert.ok(plan.steps.length > 0);
    assert.ok(isEveryStepForSelectedPlatform);

    await assert.rejects(
      uploadApp({
        settings,
        platforms: [selectedPlatform],
        dependencies: {
          doctor: runScopedDoctor,
          confirmation: {
            async confirm() {
              return false;
            },
          },
        },
      }),
      { message: 'Cancelled.' },
    );
    assert.deepEqual(settings, { ...app, ios, android });
  });
}

for (const missingPlatform of ['ios', 'android'] as const) {
  test(`an upload for ${missingPlatform} with no config block fails before preflight`, async function missingPlatformBlock(): Promise<void> {
    const app = { name: 'Demo', projectPath: tmpdir(), version: '1.0.0' };
    const settings: LaunchSettings = { ...app };

    await assert.rejects(
      uploadApp({
        settings,
        platforms: [missingPlatform],
        dependencies: {
          async doctor() {
            assert.fail('Preflight ran for a platform with no config block.');
          },
        },
      }),
      { message: `launch.config.ts has no ${missingPlatform} block.` },
    );
  });
}

test('upload stamps the next App Store Connect build number and uploads to TestFlight without review', async function uploadIos(): Promise<void> {
  const projectPath = await mkdtemp(join(tmpdir(), 'launch-upload-'));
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
    }),
    'utf8',
  );
  let reviewed = false;
  const appleClient: AppleReleaseClient = {
    async findApp() {
      return { id: 'app-1', attributes: {} };
    },
    async request(_method: string, path: string): Promise<AppleDocument> {
      const isBuildListRead = path.startsWith('/builds?');

      if (isBuildListRead) {
        return { data: [{ type: 'builds', id: 'build-41', attributes: { version: '41' } }] };
      }

      switch (path) {
        case '/buildUploads':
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
  const uploadReports = await uploadApp({
    settings,
    platforms: ['ios'],
    dependencies: {
      yes: true,
      runner,
      secrets,
      appleClient,
      appleCredentials: { keyId: 'KEY', issuerId: 'ISSUER', privateKey: 'unused' },
      doctor: async function skipDoctor(): Promise<[]> {
        return [];
      },
      upload: {
        fetchImpl: async function fakeFetch(): Promise<Response> {
          return new Response(null, { status: 200 });
        },
        pollAttempts: 1,
      },
    },
  });

  const archiveCommand = commands.find(function isArchive(command) {
    return command.includes('archive');
  });

  assert.equal(uploadReports.length, 1);
  // App Store Connect has build 41, so the archive is stamped with the next number.
  assert.ok(archiveCommand?.includes('CURRENT_PROJECT_VERSION=42'));
  // Only iOS was uploaded, so the first result is the iOS result.
  assert.equal(uploadReports[0]?.submitted, false);
  assert.equal(reviewed, false);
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
