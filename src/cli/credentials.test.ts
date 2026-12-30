import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { createAppleReply, createTestAppleCredentials } from '#src/apple/connection/apple-api.fake';
import { AppleClient } from '#src/apple/connection/client';
import type { CommandRunner } from '#src/command-runner';
import { getKeychainSecret, type KeychainRunner } from '#src/keychain';
import { createMemoryKeychain } from '#src/keychain.fake';
import { loadLaunchHistory, saveLaunchHistory } from '#src/release/launch-history';
import { createFakeStoreAccess } from '#src/store-sync/store-access.fake';
import { parseDocument, requireFields } from '#src/unknown-fields';
import { runCredentialsCommand } from '#src/cli/credentials/command';
import type { CredentialsTask } from '#src/cli/credentials/task';
import { createQuietUi } from '#src/cli/ui.fake';

const STORE_PASSWORD = 'store-password-secret';
const SAVED_SIGNING = {
  bundleIdId: 'bundle-1',
  certificateId: 'cert-1',
  certificateName: 'Demo Distribution',
  profileName: 'Demo App Store',
  teamId: 'TEAM1',
  identityAccount: 'ios:com.demo.app:identity',
};

/** keytool for tests: it lists one fingerprint and fails on any other subcommand. */
const listingKeytool: CommandRunner = {
  async run(command, commandArguments) {
    const isKeystoreListing = command == 'keytool' && commandArguments[0] == '-list';

    if (!isKeystoreListing) {
      throw new Error(`Unexpected ${command} ${commandArguments.join(' ')}`);
    }

    return { stdout: 'Alias name: upload\nSHA256: AA:BB:CC\n', stderr: '' };
  },
};

describe('runCredentialsCommand', function describeCredentialsCommand() {
  let projectPath: string;
  let settingsPath: string;
  let client: AppleClient;
  let agentMessages: string[];
  let sentStoreChanges: string[];

  beforeEach(async function createProjectAndAppleClient() {
    agentMessages = [];
    sentStoreChanges = [];
    projectPath = await mkdtemp(join(tmpdir(), 'launch-credentials-'));
    settingsPath = join(projectPath, 'launch.config.mjs');

    const launchSettings = {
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
      android: {
        name: 'Demo',
        packageName: 'com.demo.app',
        version: '1.0.0',
        versionCode: 1,
        track: 'internal',
        projectPath,
      },
    };

    await writeFile(settingsPath, `export default ${JSON.stringify(launchSettings)};\n`);

    const appleFetch = mock.fn<typeof fetch>(
      async function replyLikeAppStoreConnect(requestTarget, init) {
        const url = new URL(String(requestTarget));
        const method = init?.method ?? 'GET';
        const route = `${method} ${url.pathname}`;

        if (method != 'GET') {
          sentStoreChanges.push(route);
        }

        switch (route) {
          case 'POST /v1/devices':
            return createAppleReply(
              {
                data: {
                  type: 'devices',
                  id: 'device-1',
                  attributes: { name: 'Test iPhone', udid: 'UDID-1', status: 'ENABLED' },
                },
              },
              201,
            );
          case 'DELETE /v1/certificates/cert-1':
            return new Response(null, { status: 204 });
          default:
            return createAppleReply({ errors: [{ detail: `Unexpected ${route}` }] }, 404);
        }
      },
    );

    client = new AppleClient(createTestAppleCredentials(), {
      fetchImpl: appleFetch,
      maxRetries: 0,
    });
  });

  afterEach(async function removeProject() {
    mock.reset();
    await rm(projectPath, { recursive: true, force: true });
  });

  function collectAgentMessage(message: string): void {
    agentMessages.push(message);
  }

  function pickAgentReport(): Record<string, unknown> {
    return requireFields(
      parseDocument(agentMessages[0] ?? '', 'credentials json'),
      'credentials json',
    );
  }

  function runAgentCredentialsTask(
    credentialsTask: CredentialsTask,
    environment: NodeJS.ProcessEnv,
    secrets: KeychainRunner,
  ): Promise<void> {
    return runCredentialsCommand({
      ui: createQuietUi(false),
      out: collectAgentMessage,
      credentialsTask,
      yes: true,
      isAgentReportRequested: true,
      settingsPath,
      dependencies: {
        storeAccess: createFakeStoreAccess({ appleClient: client }),
        runner: listingKeytool,
        secrets,
        environment,
      },
    });
  }

  /** A keychain with no saved secret: security exits 44 on every lookup. */
  const emptyKeychain: KeychainRunner = {
    async run() {
      throw Object.assign(new Error('The specified item could not be found.'), { exitCode: 44 });
    },
  };

  it('registers a device and reports it', async function registersDevice() {
    await runAgentCredentialsTask(
      {
        kind: 'devices',
        action: 'register',
        deviceRegistration: { name: 'Test iPhone', udid: 'UDID-1' },
      },
      {},
      emptyKeychain,
    );

    assert.deepEqual(pickAgentReport(), {
      schemaVersion: 1,
      command: 'credentials',
      device: {
        id: 'device-1',
        name: 'Test iPhone',
        udid: 'UDID-1',
        deviceClass: null,
        status: 'ENABLED',
      },
    });
  });

  it('shows the keystore from the environment without its passwords', async function showsKeystoreStatus() {
    await runAgentCredentialsTask(
      { kind: 'keystore', action: 'status' },
      {
        LAUNCH_ANDROID_UPLOAD_KEYSTORE: Buffer.from('keystore').toString('base64'),
        LAUNCH_ANDROID_UPLOAD_KEYSTORE_PASSWORD: STORE_PASSWORD,
        LAUNCH_ANDROID_UPLOAD_KEY_ALIAS: 'upload',
      },
      emptyKeychain,
    );

    assert.deepEqual(pickAgentReport()['uploadKeystore'], {
      storedIn: 'environment',
      keyAlias: 'upload',
      sha256Fingerprint: 'AA:BB:CC',
    });
    assert.ok(!agentMessages.join('\n').includes(STORE_PASSWORD));
  });

  it('refuses to create a second upload keystore', async function refusesSecondKeystore() {
    await assert.rejects(
      function createSecondKeystore() {
        return runAgentCredentialsTask(
          { kind: 'keystore', action: 'create' },
          {
            LAUNCH_ANDROID_UPLOAD_KEYSTORE: Buffer.from('keystore').toString('base64'),
            LAUNCH_ANDROID_UPLOAD_KEYSTORE_PASSWORD: STORE_PASSWORD,
            LAUNCH_ANDROID_UPLOAD_KEY_ALIAS: 'upload',
          },
          emptyKeychain,
        );
      },
      {
        message:
          'An upload keystore for com.demo.app is already in the environment. Replacing it needs an upload key reset in Play Console.',
      },
    );
  });

  it('imports a keystore file into the keychain', async function importsKeystore() {
    const keystorePath = join(projectPath, 'upload.jks');
    const memoryKeychain = createMemoryKeychain();

    await writeFile(keystorePath, 'keystore-file');
    await runAgentCredentialsTask(
      { kind: 'keystore', action: 'import', keystorePath },
      {
        LAUNCH_ANDROID_UPLOAD_KEYSTORE_PASSWORD: STORE_PASSWORD,
        LAUNCH_ANDROID_UPLOAD_KEY_ALIAS: 'upload',
      },
      memoryKeychain.keychainRunner,
    );

    const savedKeystore = await getKeychainSecret(
      memoryKeychain.keychainRunner,
      'android:com.demo.app:upload-keystore',
    );

    assert.deepEqual(parseDocument(savedKeystore ?? '', 'saved keystore'), {
      keystore: Buffer.from('keystore-file').toString('base64'),
      storePassword: STORE_PASSWORD,
      keyAlias: 'upload',
      keyPassword: STORE_PASSWORD,
    });
    assert.deepEqual(pickAgentReport()['uploadKeystore'], {
      storedIn: 'keychain',
      keyAlias: 'upload',
      sha256Fingerprint: 'AA:BB:CC',
    });
    assert.ok(!agentMessages.join('\n').includes(STORE_PASSWORD));
  });

  it('forgets the saved signing when its certificate is revoked', async function revokesSavedCertificate() {
    await saveLaunchHistory(projectPath, { signing: { ios: SAVED_SIGNING } });
    await runAgentCredentialsTask(
      { kind: 'certificates', action: 'revoke', certificateId: 'cert-1' },
      {},
      emptyKeychain,
    );

    const launchHistory = await loadLaunchHistory(projectPath);

    assert.equal(pickAgentReport()['revokedCertificateId'], 'cert-1');
    assert.equal(launchHistory.signing?.ios, undefined);
  });

  it('keeps the saved signing when another certificate is revoked', async function revokeOtherCertificate() {
    const otherSigning = { ...SAVED_SIGNING, certificateId: 'cert-2' };

    await saveLaunchHistory(projectPath, { signing: { ios: otherSigning } });
    await runAgentCredentialsTask(
      { kind: 'certificates', action: 'revoke', certificateId: 'cert-1' },
      {},
      emptyKeychain,
    );

    const launchHistory = await loadLaunchHistory(projectPath);

    assert.deepEqual(launchHistory.signing?.ios, otherSigning);
  });

  async function declineCredentialsTask(
    credentialsTask: CredentialsTask,
    environment: NodeJS.ProcessEnv,
    secrets: KeychainRunner,
  ): Promise<void> {
    await assert.rejects(
      runCredentialsCommand({
        ui: createQuietUi(false),
        out: collectAgentMessage,
        credentialsTask,
        yes: false,
        settingsPath,
        dependencies: {
          storeAccess: createFakeStoreAccess({ appleClient: client }),
          runner: listingKeytool,
          secrets,
          environment,
        },
      }),
      { message: 'Cancelled.' },
    );
  }

  const appleChanges: { change: string; credentialsTask: CredentialsTask }[] = [
    {
      change: 'creating a certificate',
      credentialsTask: { kind: 'certificates', action: 'create' },
    },
    {
      change: 'revoking a certificate',
      credentialsTask: { kind: 'certificates', action: 'revoke', certificateId: 'cert-1' },
    },
    {
      change: 'registering a device',
      credentialsTask: {
        kind: 'devices',
        action: 'register',
        deviceRegistration: { name: 'Test iPhone', udid: 'UDID-1' },
      },
    },
    {
      change: 'disabling a device',
      credentialsTask: { kind: 'devices', action: 'disable', deviceId: 'device-1' },
    },
    {
      change: 'creating a profile',
      credentialsTask: { kind: 'profiles', action: 'create' },
    },
    {
      change: 'deleting a profile',
      credentialsTask: { kind: 'profiles', action: 'delete', profileId: 'profile-1' },
    },
  ];

  for (const { change, credentialsTask } of appleChanges) {
    it(`saying "no" to ${change} changes nothing`, async function declineAppleChange() {
      await saveLaunchHistory(projectPath, { signing: { ios: SAVED_SIGNING } });
      await declineCredentialsTask(credentialsTask, {}, emptyKeychain);

      const launchHistory = await loadLaunchHistory(projectPath);

      assert.deepEqual(sentStoreChanges, []);
      assert.deepEqual(launchHistory.signing?.ios, SAVED_SIGNING);
    });
  }

  it('saying "no" to a new upload keystore saves nothing in the keychain', async function declineNewKeystore() {
    const memoryKeychain = createMemoryKeychain();

    await declineCredentialsTask(
      { kind: 'keystore', action: 'create' },
      {},
      memoryKeychain.keychainRunner,
    );

    assert.equal(memoryKeychain.storedSecrets.size, 0);
  });

  it('saying "no" to a keystore import saves nothing in the keychain', async function declineImport() {
    const keystorePath = join(projectPath, 'upload.jks');
    const memoryKeychain = createMemoryKeychain();

    await writeFile(keystorePath, 'keystore-file');
    await declineCredentialsTask(
      { kind: 'keystore', action: 'import', keystorePath },
      {
        LAUNCH_ANDROID_UPLOAD_KEYSTORE_PASSWORD: STORE_PASSWORD,
        LAUNCH_ANDROID_UPLOAD_KEY_ALIAS: 'upload',
      },
      memoryKeychain.keychainRunner,
    );

    assert.equal(memoryKeychain.storedSecrets.size, 0);
  });

  it('asks for saved signing before creating a profile', async function needsSavedSigning() {
    await assert.rejects(
      function createProfileWithoutSigning() {
        return runAgentCredentialsTask({ kind: 'profiles', action: 'create' }, {}, emptyKeychain);
      },
      {
        message:
          'No saved signing in .launch. Run launch credentials certificates create or launch upload first.',
      },
    );
  });
});
