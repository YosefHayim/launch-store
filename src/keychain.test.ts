import assert from 'node:assert/strict';
import test from 'node:test';

import {
  loadAppleCredentials,
  getKeychainSecret,
  saveKeychainSecret,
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
