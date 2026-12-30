import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import test, { type TestContext } from 'node:test';

import type { AppleRequestClient } from '#src/apple/connection/client';
import { runCredentialsCommand } from '#src/cli/credentials/command';
import { createProjectFolder, saveSettingsFile } from '#src/cli/settings-folder.fake';
import { createQuietUi } from '#src/cli/ui.fake';
import type { CommandRunner } from '#src/command-runner';
import { createMemoryKeychain } from '#src/keychain.fake';
import { loadLaunchHistory, saveLaunchHistory } from '#src/release/launch-history';
import { createFakeStoreAccess } from '#src/store-sync/store-access.fake';

const PROFILE_DUMP =
  '<key>UUID</key><string>UUID-1</string><key>TeamIdentifier</key><array><string>TEAM2</string></array>';

/** openssl and security for tests: openssl leaves an empty file, and security reads the profile. */
const signingTools: CommandRunner = {
  async run(command, commandArguments) {
    if (command != 'openssl') {
      return { stdout: PROFILE_DUMP, stderr: '' };
    }

    for (const fileFlag of ['-out', '-keyout']) {
      if (commandArguments.includes(fileFlag)) {
        const filePath = commandArguments[commandArguments.indexOf(fileFlag) + 1] ?? '';

        // biome-ignore lint/performance/noAwaitInLoops: one small file at a time.
        await writeFile(filePath, '');
      }
    }

    return { stdout: '', stderr: '' };
  },
};

const appleAccount: AppleRequestClient = {
  async request(method, path) {
    switch (`${method} ${path}`) {
      case 'GET /bundleIds?filter[identifier]=com.demo.app&limit=1':
        return { data: [{ id: 'bundle-1', attributes: {} }] };
      case 'POST /certificates':
        return { data: { id: 'cert-new', attributes: { certificateContent: 'Y2VydA==' } } };
      case 'POST /profiles':
        return { data: { id: 'profile-new', attributes: { profileContent: 'cHJvZmlsZQ==' } } };
      default:
        throw new Error(`Unexpected ${method} ${path}`);
    }
  },
};

async function saveDemoProject(projectPath: string): Promise<string> {
  return saveSettingsFile(projectPath, {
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
  });
}

async function createSigning(kind: 'certificates' | 'profiles', projectPath: string) {
  const settingsPath = await saveDemoProject(projectPath);

  await runCredentialsCommand({
    ui: createQuietUi(true),
    credentialsTask: { kind, action: 'create' },
    yes: true,
    settingsPath,
    dependencies: {
      storeAccess: createFakeStoreAccess({ appleClient: appleAccount }),
      runner: signingTools,
      secrets: createMemoryKeychain().keychainRunner,
      homeDirectory: projectPath,
    },
  });

  const launchHistory = await loadLaunchHistory(projectPath);

  return launchHistory.signing?.ios;
}

test('a new certificate is saved for the next upload', async function saveNewCertificate(testContext: TestContext) {
  const projectPath = await createProjectFolder(testContext);
  const savedSigning = await createSigning('certificates', projectPath);

  assert.deepEqual(savedSigning, {
    bundleIdId: 'bundle-1',
    certificateId: 'cert-new',
    certificateName: 'Demo Launch Distribution',
    profileName: 'Demo Launch App Store',
    teamId: 'TEAM2',
    identityAccount: 'ios:com.demo.app:identity',
  });
});

test('a new profile is saved for the next upload, with the certificate it belongs to', async function saveNewProfile(testContext: TestContext) {
  const projectPath = await createProjectFolder(testContext);
  const signingBefore = {
    bundleIdId: 'bundle-1',
    certificateId: 'cert-1',
    certificateName: 'Demo Launch Distribution',
    profileName: 'Old profile',
    teamId: 'TEAM1',
    identityAccount: 'ios:com.demo.app:identity',
  };

  await saveLaunchHistory(projectPath, { signing: { ios: signingBefore } });

  const savedSigning = await createSigning('profiles', projectPath);

  assert.deepEqual(savedSigning, {
    ...signingBefore,
    profileName: 'Demo Launch App Store',
    teamId: 'TEAM2',
  });
});
