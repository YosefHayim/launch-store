import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import test from 'node:test';

import type { CommandRunner } from '#src/command-runner';
import {
  createUploadKeystore,
  getUploadCertificateFingerprint,
} from '#src/release/upload-keystore';

const UPLOAD_KEYSTORE = {
  keystore: Buffer.from('keystore-file').toString('base64'),
  storePassword: 'store-password',
  keyAlias: 'upload',
  keyPassword: 'key-password',
};

test('createUploadKeystore runs keytool with the password in the environment', async function createKeystore(): Promise<void> {
  const keytoolArguments: (readonly string[])[] = [];
  let keytoolStorePassword: string | undefined;
  const runner: CommandRunner = {
    async run(_command, commandArguments, runSettings) {
      keytoolArguments.push(commandArguments);
      keytoolStorePassword = runSettings?.environment?.['LAUNCH_KEYTOOL_STORE_PASSWORD'];
      // The keystore path follows the -keystore flag name.
      await writeFile(
        commandArguments[commandArguments.indexOf('-keystore') + 1] ?? '',
        'keystore-file',
      );

      return { stdout: '', stderr: '' };
    },
  };

  const uploadKeystore = await createUploadKeystore('Demo', runner);

  assert.equal(uploadKeystore.keystore, Buffer.from('keystore-file').toString('base64'));
  assert.equal(uploadKeystore.keyAlias, 'upload');
  assert.equal(uploadKeystore.keyPassword, uploadKeystore.storePassword);
  assert.equal(keytoolStorePassword, uploadKeystore.storePassword);
  assert.ok(!keytoolArguments.flat().includes(uploadKeystore.storePassword));
});

test('an app name with a comma or another special character stays one whole name in the upload key', async function escapeAppName(): Promise<void> {
  let certificateOwner = '';
  const runner: CommandRunner = {
    async run(_command, commandArguments) {
      // The owner follows the -dname flag name.
      certificateOwner = commandArguments[commandArguments.indexOf('-dname') + 1] ?? '';
      await writeFile(
        commandArguments[commandArguments.indexOf('-keystore') + 1] ?? '',
        'keystore-file',
      );

      return { stdout: '', stderr: '' };
    },
  };

  await createUploadKeystore('Rise, "Shine" + Co; a\\b #1 <x=y>', runner);

  assert.equal(certificateOwner, 'CN=Rise\\, \\"Shine\\" \\+ Co\\; a\\\\b \\#1 \\<x\\=y\\>');
});

test('getUploadCertificateFingerprint reads the SHA-256 line', async function readFingerprint(): Promise<void> {
  const runner: CommandRunner = {
    async run(_command, commandArguments, runSettings) {
      assert.ok(!commandArguments.includes('store-password'));
      assert.equal(runSettings?.environment?.['LAUNCH_KEYTOOL_KEY_PASSWORD'], 'key-password');

      return {
        stdout: 'Alias name: upload\nSHA1: 11:22\nSHA256: AB:CD:EF\n',
        stderr: '',
      };
    },
  };

  assert.equal(await getUploadCertificateFingerprint(UPLOAD_KEYSTORE, runner), 'AB:CD:EF');
});

test('the fingerprint is read from an indented line, not from the signature algorithm', async function readIndentedFingerprint(): Promise<void> {
  const runner: CommandRunner = {
    async run() {
      return {
        stdout:
          'Signature algorithm name: SHA256withRSA\nCertificate fingerprints:\r\n\t SHA1: 11:22\r\n\t SHA256: 1A:2B:9F\r\nSHA256: 00:11\n',
        stderr: '',
      };
    },
  };

  assert.equal(await getUploadCertificateFingerprint(UPLOAD_KEYSTORE, runner), '1A:2B:9F');
});

test('getUploadCertificateFingerprint fails when keytool lists none', async function missingFingerprint(): Promise<void> {
  const runner: CommandRunner = {
    async run() {
      return { stdout: 'Alias name: upload\n', stderr: '' };
    },
  };

  await assert.rejects(getUploadCertificateFingerprint(UPLOAD_KEYSTORE, runner), {
    message: 'keytool listed no SHA-256 fingerprint for upload.',
  });
});
