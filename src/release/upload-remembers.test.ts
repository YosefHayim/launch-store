import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { createDemoAppStore } from '#src/apple/connection/apple-api.fake';
import type { AppleRequestClient } from '#src/apple/connection/client';
import type { AppleDocument } from '#src/apple/connection/documents';
import type { CommandRunner } from '#src/command-runner';
import { SECURITY_TOOL_PATH } from '#src/keychain';
import { createMemoryKeychain, type MemoryKeychain } from '#src/keychain.fake';
import { loadLaunchHistory } from '#src/release/launch-history';
import { uploadApp } from '#src/release/upload';
import type { Platform } from '#src/settings/launch-settings';

const PROFILE_PLIST =
  '<key>UUID</key><string>UUID-1</string><key>TeamIdentifier</key><array><string>TEAM1</string></array>';

/** An App Store that makes one certificate per request and takes build 42 after build 41. */
function createSigningAppStore(sentRequests: string[]): AppleRequestClient {
  return createDemoAppStore({
    versions: [],
    async request(method: string, path: string): Promise<AppleDocument> {
      const sentRequest = `${method} ${path}`;

      sentRequests.push(sentRequest);

      if (path.includes('filter[version]=42')) {
        return { data: [{ id: 'build-1', attributes: { processingState: 'VALID' } }] };
      }

      if (path.startsWith('/builds?')) {
        return { data: [{ id: 'build-41', attributes: { version: '41' } }] };
      }

      if (path.startsWith('/bundleIds?')) {
        return { data: [{ id: 'bundle-1', attributes: {} }] };
      }

      switch (sentRequest) {
        case 'POST /certificates':
          return { data: { id: 'cert-1', attributes: { certificateContent: 'Y2VydA==' } } };
        case 'POST /profiles':
          return { data: { id: 'profile-1', attributes: { profileContent: 'cHJvZmlsZQ==' } } };
        case 'POST /buildUploads':
          return { data: { id: 'upload-1', attributes: {} } };
        case 'POST /buildUploadFiles':
          return {
            data: {
              id: 'file-1',
              attributes: {
                uploadOperations: [{ url: 'https://upload.example/ipa', offset: 0, length: 3 }],
              },
            },
          };
        default:
          return { data: [] };
      }
    },
  });
}

/** openssl, security and Xcode for tests. Each writes the file that the real tool writes. */
function createBuildTools(isXcodeBroken: boolean): CommandRunner {
  return {
    async run(command, commandArguments) {
      const [action] = commandArguments;

      function pickFlagPath(flagName: string): string {
        return commandArguments[commandArguments.indexOf(flagName) + 1] ?? '';
      }

      switch (`${command} ${action}`) {
        case 'openssl req':
        case 'openssl pkcs12':
          await writeFile(pickFlagPath('-out'), 'made-up file');

          return { stdout: '', stderr: '' };
        case `${SECURITY_TOOL_PATH} cms`:
          return { stdout: PROFILE_PLIST, stderr: '' };
        case 'plutil -extract':
          return { stdout: '42', stderr: '' };
        default:
          break;
      }

      if (command != 'xcodebuild') {
        return { stdout: '', stderr: '' };
      }

      if (isXcodeBroken) {
        throw new Error('xcodebuild exited 65.');
      }

      if (action == '-exportArchive') {
        await writeFile(join(pickFlagPath('-exportPath'), 'Demo.ipa'), 'ipa');
      } else {
        const archivedApp = join(
          pickFlagPath('-archivePath'),
          'Products',
          'Applications',
          'Demo.app',
        );

        await mkdir(archivedApp, { recursive: true });
      }

      return { stdout: '', stderr: '' };
    },
  };
}

describe('what an upload that stops halfway remembers', function describeHalfUpload() {
  const realHomeDirectory = process.env['HOME'];
  let projectPath: string;
  let sentRequests: string[];
  let memoryKeychain: MemoryKeychain;

  beforeEach(async function createProject() {
    projectPath = await mkdtemp(join(tmpdir(), 'launch-half-upload-'));
    sentRequests = [];
    memoryKeychain = createMemoryKeychain();
    // The signing profile is installed in the home folder, so the test gets its own.
    process.env['HOME'] = projectPath;

    await mkdir(join(projectPath, 'ios', 'Demo.xcodeproj'), { recursive: true });
    await mkdir(join(projectPath, 'android'), { recursive: true });
  });

  afterEach(async function removeProject() {
    if (realHomeDirectory == null) {
      delete process.env['HOME'];
    } else {
      process.env['HOME'] = realHomeDirectory;
    }

    await rm(projectPath, { recursive: true, force: true });
  });

  function uploadDemo(platforms: readonly Platform[], isXcodeBroken: boolean) {
    const app = { name: 'Demo', projectPath, version: '1.0.0' };

    return uploadApp({
      settings: {
        ...app,
        ios: { ...app, bundleId: 'com.demo.app', buildNumber: 1, scheme: 'Demo' },
        android: { ...app, packageName: 'com.demo.app', track: 'internal', versionCode: 1 },
      },
      platforms,
      dependencies: {
        yes: true,
        runner: createBuildTools(isXcodeBroken),
        secrets: memoryKeychain.keychainRunner,
        appleClient: createSigningAppStore(sentRequests),
        async doctor() {
          return [];
        },
        async loadServiceAccountKey() {
          throw new Error('No Google Play key.');
        },
        upload: {
          async fetchImpl() {
            return new Response(null, { status: 200 });
          },
          async sleep() {},
        },
      },
    });
  }

  it('signs the next try with the certificate made before the build failed', async function reuseCertificate() {
    await assert.rejects(uploadDemo(['ios'], true), { message: 'xcodebuild exited 65.' });

    const historyAfterFailure = await loadLaunchHistory(projectPath);

    assert.equal(historyAfterFailure.signing?.ios?.certificateId, 'cert-1');
    // Nothing was uploaded, so there is no upload to remember.
    assert.equal(historyAfterFailure.lastUpload, undefined);

    await uploadDemo(['ios'], false);

    const createdCertificates = sentRequests.filter(function isCertificateCreation(sentRequest) {
      return sentRequest == 'POST /certificates';
    });

    assert.equal(createdCertificates.length, 1);
  });

  it('makes a new certificate when the saved one is no longer in the keychain', async function replaceLostIdentity() {
    await uploadDemo(['ios'], false);
    memoryKeychain.storedSecrets.clear();
    await uploadDemo(['ios'], false);

    const createdCertificates = sentRequests.filter(function isCertificateCreation(sentRequest) {
      return sentRequest == 'POST /certificates';
    });

    assert.equal(createdCertificates.length, 2);
  });

  it('still knows the iOS upload when Android fails after it', async function rememberIosUpload() {
    await assert.rejects(uploadDemo(['ios', 'android'], false), {
      message: 'No Google Play key.',
    });

    const launchHistory = await loadLaunchHistory(projectPath);
    const rememberedPlatforms = launchHistory.lastUpload?.results.map(
      function pickPlatform(uploadReport) {
        return uploadReport.platform;
      },
    );

    assert.deepEqual(rememberedPlatforms, ['ios']);
    assert.equal(launchHistory.signing?.ios?.certificateId, 'cert-1');
  });
});
