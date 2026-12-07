import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import type { AppleDocument, AppleReleaseClient } from '#src/apple/client';
import type { KeychainRunner } from '#src/keychain';
import { ship } from '#src/release/ship';
import type { CommandRunner } from '#src/command-runner';
import type { LaunchSettings } from '#src/settings/launch-settings';

test('ship builds and uploads iOS to TestFlight without submitting for review', async function shipIos(): Promise<void> {
  const projectPath = await mkdtemp(join(tmpdir(), 'launch-ship-'));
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
      switch (path) {
        case '/buildUploads':
          return { data: [{ id: 'upload-1', attributes: {} }] };
        case '/buildUploadFiles':
          return {
            data: [
              {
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
            ],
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
  const runner: CommandRunner = {
    async run(command, commandArguments) {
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
      assert.equal(command, 'security');
      // The first arg selects the keychain action.
      assert.equal(commandArguments[0], 'find-generic-password');

      return { stdout: `${Buffer.from('stored-p12').toString('base64')}\n`, stderr: '' };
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
  const shipReports = await ship({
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

  assert.equal(shipReports.length, 1);
  // Only iOS shipped, so the first result is the iOS result.
  assert.equal(shipReports[0]?.submitted, false);
  assert.equal(reviewed, false);
});

test('ship asks once and stops before side effects when approval is declined', async function decline(): Promise<void> {
  const projectPath = await mkdtemp(join(tmpdir(), 'launch-decline-'));
  let prompts = 0;
  let commands = 0;
  await assert.rejects(
    function declinedShip() {
      return ship({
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

test('ship --yes bypasses an injected confirmation handler', async function skipApproval(): Promise<void> {
  const projectPath = await mkdtemp(join(tmpdir(), 'launch-yes-'));
  const shipReports = await ship({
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

  assert.deepEqual(shipReports, []);
});
