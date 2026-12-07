import assert from 'node:assert/strict';
import test from 'node:test';

import {
  loadAppleCredentials,
  getKeychainSecret,
  loadUploadKeystore,
  pairKeystoreWithEnvironmentPasswords,
  saveKeychainSecret,
  saveUploadKeystore,
  type KeychainRunner,
} from '#src/keychain';

test('loadAppleCredentials uses complete environment variables', async function loadFromEnvironmentVariables(): Promise<void> {
  const credentials = await loadAppleCredentials(
    {
      async run() {
        throw new Error('The keychain must not be used.');
      },
    },
    {
      LAUNCH_APPLE_KEY_ID: 'KEY',
      LAUNCH_APPLE_ISSUER_ID: 'ISSUER',
      LAUNCH_APPLE_PRIVATE_KEY: 'private-key',
    },
  );

  assert.deepEqual(credentials, {
    keyId: 'KEY',
    issuerId: 'ISSUER',
    privateKey: 'private-key',
  });
});

test('injected secret runners work without a macOS keychain', async function injected(): Promise<void> {
  const encoded = Buffer.from('secret', 'utf8').toString('base64');
  const runner: KeychainRunner = {
    async run(command, commandArguments) {
      assert.equal(command, 'security');

      // The first arg selects the security subcommand.
      const isSaveSecretCommand = commandArguments[0] == 'add-generic-password';

      if (isSaveSecretCommand) {
        // The base64 secret follows the -w flag name.
        assert.equal(commandArguments[commandArguments.indexOf('-w') + 1], encoded);

        return { stdout: '', stderr: '' };
      }

      return { stdout: `${encoded}\n`, stderr: '' };
    },
  };
  await saveKeychainSecret(runner, 'account', 'secret');

  assert.equal(await getKeychainSecret(runner, 'account'), 'secret');
});

test('loadUploadKeystore reads the LAUNCH_ANDROID_UPLOAD variables first', async function loadKeystoreFromEnvironment(): Promise<void> {
  const foundKeystore = await loadUploadKeystore(
    'com.demo.app',
    {
      async run() {
        throw new Error('The keychain must not be used.');
      },
    },
    {
      LAUNCH_ANDROID_UPLOAD_KEYSTORE: 'a2V5c3RvcmU=',
      LAUNCH_ANDROID_UPLOAD_KEYSTORE_PASSWORD: 'store-password',
      LAUNCH_ANDROID_UPLOAD_KEY_ALIAS: 'upload',
      LAUNCH_ANDROID_UPLOAD_KEY_PASSWORD: 'key-password',
    },
  );

  assert.deepEqual(foundKeystore, {
    storedIn: 'environment',
    uploadKeystore: {
      keystore: 'a2V5c3RvcmU=',
      storePassword: 'store-password',
      keyAlias: 'upload',
      keyPassword: 'key-password',
    },
  });
});

test('loadUploadKeystore returns null when the keychain has none', async function missingKeystore(): Promise<void> {
  const foundKeystore = await loadUploadKeystore(
    'com.demo.app',
    {
      async run() {
        throw Object.assign(new Error('The specified item could not be found.'), { exitCode: 44 });
      },
    },
    {},
  );

  assert.equal(foundKeystore, null);
});

test('saveUploadKeystore and loadUploadKeystore share one keychain account', async function roundTripKeystore(): Promise<void> {
  const savedSecrets = new Map<string, string>();
  const runner: KeychainRunner = {
    async run(_command, commandArguments) {
      // The account name follows the -a flag name.
      const account = commandArguments[commandArguments.indexOf('-a') + 1] ?? '';
      const isSaveSecretCommand = commandArguments[0] == 'add-generic-password';

      if (isSaveSecretCommand) {
        // The base64 secret follows the -w flag name.
        savedSecrets.set(account, commandArguments[commandArguments.indexOf('-w') + 1] ?? '');

        return { stdout: '', stderr: '' };
      }

      return { stdout: `${savedSecrets.get(account) ?? ''}\n`, stderr: '' };
    },
  };
  const uploadKeystore = {
    keystore: 'a2V5c3RvcmU=',
    storePassword: 'store-password',
    keyAlias: 'upload',
    keyPassword: 'store-password',
  };

  await saveUploadKeystore('com.demo.app', uploadKeystore, runner);

  assert.deepEqual([...savedSecrets.keys()], ['android:com.demo.app:upload-keystore']);
  assert.deepEqual(await loadUploadKeystore('com.demo.app', runner, {}), {
    storedIn: 'keychain',
    uploadKeystore,
  });
});

test('pairKeystoreWithEnvironmentPasswords falls back to the store password', function keyPasswordFallback(): void {
  const uploadKeystore = pairKeystoreWithEnvironmentPasswords('a2V5c3RvcmU=', {
    LAUNCH_ANDROID_UPLOAD_KEYSTORE_PASSWORD: 'store-password',
    LAUNCH_ANDROID_UPLOAD_KEY_ALIAS: 'upload',
  });

  assert.equal(uploadKeystore.keyPassword, 'store-password');
});

test('pairKeystoreWithEnvironmentPasswords needs the alias', function missingAlias(): void {
  assert.throws(
    function pairWithoutAlias() {
      return pairKeystoreWithEnvironmentPasswords('a2V5c3RvcmU=', {
        LAUNCH_ANDROID_UPLOAD_KEYSTORE_PASSWORD: 'store-password',
      });
    },
    {
      message:
        'The upload keystore needs LAUNCH_ANDROID_UPLOAD_KEYSTORE_PASSWORD and LAUNCH_ANDROID_UPLOAD_KEY_ALIAS.',
    },
  );
});
