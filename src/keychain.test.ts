import assert from 'node:assert/strict';
import test from 'node:test';

import { loadAppleCredentials, loadDemoAccountPassword } from '#src/store-credentials';
import { getKeychainSecret, saveKeychainSecret } from '#src/keychain';
import {
  loadUploadKeystore,
  pairKeystoreWithEnvironmentPasswords,
  saveUploadKeystore,
} from '#src/saved-upload-keystore';
import type { KeychainRunner } from '#src/keychain';
import { createMemoryKeychain, type MemoryKeychain } from '#src/keychain.fake';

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

test('a half-set Apple key stops and names what is missing, never using another key', async function rejectHalfSetAppleKey(): Promise<void> {
  const memoryKeychain = createMemoryKeychain();

  await saveKeychainSecret(
    memoryKeychain.keychainRunner,
    'apple',
    JSON.stringify({ keyId: 'OTHER', issuerId: 'OTHER', privateKey: 'other-key' }),
  );

  await assert.rejects(
    loadAppleCredentials(memoryKeychain.keychainRunner, {
      LAUNCH_APPLE_KEY_ID: 'KEY',
      LAUNCH_APPLE_ISSUER_ID: '',
    }),
    {
      message:
        'The Apple key in the environment is incomplete. Missing: LAUNCH_APPLE_ISSUER_ID, LAUNCH_APPLE_PRIVATE_KEY. Set all three LAUNCH_APPLE_* variables, or none to use the key saved by launch init.',
    },
  );
  await assert.rejects(
    loadAppleCredentials(memoryKeychain.keychainRunner, {
      LAUNCH_APPLE_ISSUER_ID: 'ISSUER',
      LAUNCH_APPLE_PRIVATE_KEY: 'private-key',
    }),
    {
      message:
        'The Apple key in the environment is incomplete. Missing: LAUNCH_APPLE_KEY_ID. Set all three LAUNCH_APPLE_* variables, or none to use the key saved by launch init.',
    },
  );
});

test('the saved Apple key is used when the environment has none', async function useSavedAppleKey(): Promise<void> {
  const memoryKeychain = createMemoryKeychain();
  const savedAppleKey = { keyId: 'KEY', issuerId: 'ISSUER', privateKey: 'private-key' };

  await saveKeychainSecret(memoryKeychain.keychainRunner, 'apple', JSON.stringify(savedAppleKey));

  const credentials = await loadAppleCredentials(memoryKeychain.keychainRunner, {
    LAUNCH_APPLE_KEY_ID: '',
  });

  assert.deepEqual(credentials, savedAppleKey);
});

test('saveKeychainSecret sends the secret on stdin, never as an argument', async function saveOnStdin(): Promise<void> {
  const memoryKeychain = createMemoryKeychain();

  await saveKeychainSecret(memoryKeychain.keychainRunner, 'account', 'secret');

  assert.equal(await getKeychainSecret(memoryKeychain.keychainRunner, 'account'), 'secret');
  assert.equal(
    memoryKeychain.storedSecrets.get('account'),
    `b64:${Buffer.from('secret').toString('base64')}`,
  );
  assert.ok(!isSentAsArgument(memoryKeychain, Buffer.from('secret').toString('base64')));
});

test('a failed keychain read never puts the secret in an error', async function readAsSecret(): Promise<void> {
  let isMarkedAsSecret: boolean | undefined;

  await getKeychainSecret(
    {
      async run(_command, _commandArguments, runSettings) {
        isMarkedAsSecret = runSettings?.printsSecret;

        return { stdout: 'made-up-secret\n', stderr: '' };
      },
    },
    'account',
  );

  // The command runner leaves the output of a marked command out of its errors.
  assert.equal(isMarkedAsSecret, true);
});

test('a secret too long for one security line is saved in parts and read back whole', async function saveInParts(): Promise<void> {
  const memoryKeychain = createMemoryKeychain();
  const longSecret = 'k'.repeat(10_000);

  await saveKeychainSecret(memoryKeychain.keychainRunner, 'google:com.demo.app', longSecret);

  // Matches the parts marker of a save: parts:<save ID>:5.
  assert.match(
    memoryKeychain.storedSecrets.get('google:com.demo.app') ?? '',
    /^parts:[0-9a-f-]+:5$/,
  );
  assert.equal(
    await getKeychainSecret(memoryKeychain.keychainRunner, 'google:com.demo.app'),
    longSecret,
  );
  assert.ok(!isSentAsArgument(memoryKeychain, 'kkkk'));
});

test('a shorter save deletes the parts a longer save left behind', async function deleteOldParts(): Promise<void> {
  const memoryKeychain = createMemoryKeychain();

  await saveKeychainSecret(memoryKeychain.keychainRunner, 'apple', 'k'.repeat(10_000));
  await saveKeychainSecret(memoryKeychain.keychainRunner, 'apple', 'short');

  assert.deepEqual([...memoryKeychain.storedSecrets.keys()], ['apple']);
  assert.equal(await getKeychainSecret(memoryKeychain.keychainRunner, 'apple'), 'short');
});

test('getKeychainSecret fails loudly when a saved part is missing', async function missingPart(): Promise<void> {
  const memoryKeychain = createMemoryKeychain();

  await saveKeychainSecret(memoryKeychain.keychainRunner, 'apple', 'k'.repeat(10_000));

  const secondPartAccount = findPartAccount(memoryKeychain, 2);

  memoryKeychain.storedSecrets.delete(secondPartAccount);

  await assert.rejects(getKeychainSecret(memoryKeychain.keychainRunner, 'apple'), {
    message: `The keychain is missing ${secondPartAccount}. Run launch init again.`,
  });
});

test('a long save that stops partway keeps the earlier secret readable', async function keepSecretAfterFailedSave(): Promise<void> {
  const memoryKeychain = createMemoryKeychain();
  const firstSecret = 'a'.repeat(10_000);

  await saveKeychainSecret(memoryKeychain.keychainRunner, 'apple', firstSecret);

  let savesSent = 0;
  const failingSecondSave: KeychainRunner = {
    async run(command, commandArguments, runSettings) {
      const isSave = commandArguments[0] == '-i';

      if (isSave) {
        savesSent += 1;
      }

      const isSecondSave = savesSent == 2;

      if (isSecondSave) {
        throw new Error('User canceled the keychain prompt.');
      }

      return memoryKeychain.keychainRunner.run(command, commandArguments, runSettings);
    },
  };

  await assert.rejects(saveKeychainSecret(failingSecondSave, 'apple', 'b'.repeat(10_000)), {
    message: /Could not save apple:[0-9a-f-]+:part-2 in the keychain/,
  });
  assert.equal(await getKeychainSecret(memoryKeychain.keychainRunner, 'apple'), firstSecret);
});

test('saveKeychainSecret refuses a secret larger than the part limit and saves nothing', async function rejectHugeSecret(): Promise<void> {
  const memoryKeychain = createMemoryKeychain();

  await assert.rejects(
    saveKeychainSecret(memoryKeychain.keychainRunner, 'apple', 'k'.repeat(200_000)),
    {
      message: 'The secret for apple is too large to save in the keychain.',
    },
  );
  assert.equal(memoryKeychain.storedSecrets.size, 0);
});

test('getKeychainSecret fails on a part list above the part limit without reading parts', async function rejectHugePartList(): Promise<void> {
  const memoryKeychain = createMemoryKeychain();

  memoryKeychain.storedSecrets.set('apple', 'parts:0f0f:100000');

  await assert.rejects(
    getKeychainSecret(memoryKeychain.keychainRunner, 'apple'),
    /has a broken part list/,
  );
  assert.equal(memoryKeychain.sentArgumentLists.length, 1);
});

test('getKeychainSecret refuses a damaged part list', async function rejectDamagedPartList(): Promise<void> {
  const damagedPartLists = [
    'parts:XYZ:2',
    'parts:0f0f',
    'parts:0f0f:0',
    'parts:0f0f:two',
    'parts:0f0f:2:9',
  ];

  for (const damagedPartList of damagedPartLists) {
    const memoryKeychain = createMemoryKeychain();

    memoryKeychain.storedSecrets.set('apple', damagedPartList);

    // biome-ignore lint/performance/noAwaitInLoops: one part list at a time names the one that failed.
    await assert.rejects(getKeychainSecret(memoryKeychain.keychainRunner, 'apple'), {
      message: 'The keychain item apple has a broken part list. Run launch init again.',
    });
  }
});

test('loadDemoAccountPassword reads a password saved by hand as plain text', async function readHandSavedPassword(): Promise<void> {
  const memoryKeychain = createMemoryKeychain();

  memoryKeychain.storedSecrets.set('apple:demo-account-password:com.demo.app', 'hunter2!');

  assert.equal(
    await loadDemoAccountPassword('com.demo.app', memoryKeychain.keychainRunner, {}),
    'hunter2!',
  );
});

test('getKeychainSecret still reads a JSON secret saved without base64', async function readUnencodedSecret(): Promise<void> {
  const memoryKeychain = createMemoryKeychain();

  memoryKeychain.storedSecrets.set('apple', '{"keyId":"KEY"}');

  assert.equal(await getKeychainSecret(memoryKeychain.keychainRunner, 'apple'), '{"keyId":"KEY"}');
});

test('saveKeychainSecret refuses an account that security -i would split', async function rejectUnsafeAccount(): Promise<void> {
  const memoryKeychain = createMemoryKeychain();

  await assert.rejects(
    saveKeychainSecret(memoryKeychain.keychainRunner, 'apple -w other', 'secret'),
    /may only use letters, digits, dots, underscores, colons, and dashes/,
  );
  assert.equal(memoryKeychain.storedSecrets.size, 0);
});

function findPartAccount(memoryKeychain: MemoryKeychain, partNumber: number): string {
  const partAccount = [...memoryKeychain.storedSecrets.keys()].find(function isWantedPart(account) {
    return account.endsWith(`:part-${partNumber}`);
  });
  const hasPartAccount = partAccount != null;

  if (!hasPartAccount) {
    throw new Error(`No keychain part ${partNumber} was saved.`);
  }

  return partAccount;
}

function isSentAsArgument(memoryKeychain: MemoryKeychain, secretPart: string): boolean {
  return memoryKeychain.sentArgumentLists.some(function hasSecretArgument(sentArguments) {
    return sentArguments.some(function isSecretArgument(sentArgument) {
      return sentArgument.includes(secretPart);
    });
  });
}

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
  const memoryKeychain = createMemoryKeychain();
  const uploadKeystore = {
    keystore: 'a2V5c3RvcmU=',
    storePassword: 'store-password',
    keyAlias: 'upload',
    keyPassword: 'store-password',
  };

  await saveUploadKeystore('com.demo.app', uploadKeystore, memoryKeychain.keychainRunner);

  assert.deepEqual(
    [...memoryKeychain.storedSecrets.keys()],
    ['android:com.demo.app:upload-keystore'],
  );
  assert.deepEqual(await loadUploadKeystore('com.demo.app', memoryKeychain.keychainRunner, {}), {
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
