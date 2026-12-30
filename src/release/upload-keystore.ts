// Makes and checks the Play upload keystore with keytool. Passwords reach keytool through
// environment variables, so they stay out of the process list.
//
// @see https://docs.oracle.com/en/java/javase/21/docs/specs/man/keytool.html

import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { CommandRunner } from '#src/command-runner';
import type { UploadKeystore } from '#src/saved-upload-keystore';

const UPLOAD_KEY_ALIAS = 'upload';
const STORE_PASSWORD_VARIABLE = 'LAUNCH_KEYTOOL_STORE_PASSWORD';
const KEY_PASSWORD_VARIABLE = 'LAUNCH_KEYTOOL_KEY_PASSWORD';
const OWNER_NAME_SPECIAL_CHARACTERS = ',=+<>#;"\\';

/**
 * A new RSA upload key with a random password, valid for about 27 years.
 * A PKCS12 keystore keeps one password, so the key password is the store password.
 * @see https://reactnative.dev/docs/signed-apk-android
 */
export async function createUploadKeystore(
  appName: string,
  runner: CommandRunner,
): Promise<UploadKeystore> {
  const keystoreFolder = await mkdtemp(join(tmpdir(), 'launch-keystore-'));
  const keystorePath = join(keystoreFolder, 'upload.jks');
  const storePassword = randomBytes(24).toString('hex');

  try {
    await runner.run(
      'keytool',
      [
        '-genkeypair',
        '-storetype',
        'PKCS12',
        '-keystore',
        keystorePath,
        '-alias',
        UPLOAD_KEY_ALIAS,
        '-keyalg',
        'RSA',
        '-keysize',
        '2048',
        '-validity',
        '10000',
        '-dname',
        `CN=${escapeOwnerName(appName)}`,
        '-storepass:env',
        STORE_PASSWORD_VARIABLE,
      ],
      { environment: { [STORE_PASSWORD_VARIABLE]: storePassword } },
    );

    const keystore = (await readFile(keystorePath)).toString('base64');

    return { keystore, storePassword, keyAlias: UPLOAD_KEY_ALIAS, keyPassword: storePassword };
  } finally {
    await rm(keystoreFolder, { recursive: true, force: true });
  }
}

/**
 * Puts a backslash before each character that keytool would read as the end of the name.
 * @see https://docs.oracle.com/en/java/javase/21/docs/specs/man/keytool.html
 */
function escapeOwnerName(appName: string): string {
  let escapedName = '';

  for (const character of appName) {
    if (OWNER_NAME_SPECIAL_CHARACTERS.includes(character)) {
      escapedName += '\\';
    }

    escapedName += character;
  }

  return escapedName;
}

/**
 * The SHA-256 fingerprint of the upload certificate, the one Play Console shows under
 * App signing. keytool fails here when a password or the alias is wrong.
 */
export async function getUploadCertificateFingerprint(
  uploadKeystore: UploadKeystore,
  runner: CommandRunner,
): Promise<string> {
  const keystoreFolder = await mkdtemp(join(tmpdir(), 'launch-keystore-'));
  const keystorePath = join(keystoreFolder, 'upload.jks');

  try {
    await writeFile(keystorePath, Buffer.from(uploadKeystore.keystore, 'base64'), { mode: 0o600 });

    const keystoreListing = await runner.run(
      'keytool',
      [
        '-list',
        '-v',
        '-keystore',
        keystorePath,
        '-alias',
        uploadKeystore.keyAlias,
        '-storepass:env',
        STORE_PASSWORD_VARIABLE,
        '-keypass:env',
        KEY_PASSWORD_VARIABLE,
      ],
      {
        environment: {
          [STORE_PASSWORD_VARIABLE]: uploadKeystore.storePassword,
          [KEY_PASSWORD_VARIABLE]: uploadKeystore.keyPassword,
        },
      },
    );
    const fingerprint = findSha256Fingerprint(keystoreListing.stdout);

    if (fingerprint == null) {
      throw new Error(`keytool listed no SHA-256 fingerprint for ${uploadKeystore.keyAlias}.`);
    }

    return fingerprint;
  } finally {
    await rm(keystoreFolder, { recursive: true, force: true });
  }
}

function findSha256Fingerprint(keystoreListing: string): string | null {
  // A line such as "SHA256: 1A:2B:...:9F"; the fingerprint is the colon-separated hex pairs.
  const fingerprintLine = /SHA256:\s*([0-9A-F]{2}(?::[0-9A-F]{2})+)/.exec(keystoreListing);

  return fingerprintLine?.[1] ?? null;
}
