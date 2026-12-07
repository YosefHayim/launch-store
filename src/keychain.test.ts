import assert from 'node:assert/strict';
import test from 'node:test';

import { readAppleCredentials, readRawItem, writeRawItem, type SecretRunner } from './keychain.ts';

test('readAppleCredentials uses complete environment variables', async function readEnv(): Promise<void> {
  const credentials = await readAppleCredentials(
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
  const runner: SecretRunner = {
    async run(command, args) {
      assert.equal(command, 'security');

      // The first arg selects the security subcommand.
      const isSaveSecretCommand = args[0] == 'add-generic-password';

      if (isSaveSecretCommand) {
        // The base64 secret follows the -w flag name.
        assert.equal(args[args.indexOf('-w') + 1], encoded);

        return { stdout: '', stderr: '' };
      }

      return { stdout: `${encoded}\n`, stderr: '' };
    },
  };
  await writeRawItem(runner, 'account', 'secret');

  assert.equal(await readRawItem(runner, 'account'), 'secret');
});
