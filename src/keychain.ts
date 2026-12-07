// Secrets live in the macOS keychain, or in env vars on CI.
//
// `security -w` takes the value as an argument, so the base64 secret is briefly
// visible in the process list. That is the same trade-off the previous CLI
// made; use env vars on shared machines.

import { pickCommandExitCode, childProcessRunner } from '#src/command-runner';
import type { AppleCredentials } from '#src/apple/client';
import { parseDocument, requireFields, pickString } from '#src/unknown-fields';

/** The keychain service name every Launch secret is saved under. */
export const KEYCHAIN_SERVICE = 'launch';
const KEYCHAIN_SECRET_MISSING_EXIT_CODE = 44;

export interface KeychainRunner {
  run(
    command: string,
    commandArguments: readonly string[],
  ): Promise<{ stdout: string; stderr: string }>;
}

export const macosKeychainRunner: KeychainRunner = {
  run(command, commandArguments) {
    const isMacOs = process.platform == 'darwin';

    if (!isMacOs) {
      throw new Error('The keychain needs macOS. Use the LAUNCH_* environment variables instead.');
    }

    return childProcessRunner.run(command, commandArguments);
  },
};

export async function loadAppleCredentials(
  runner: KeychainRunner = macosKeychainRunner,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<AppleCredentials> {
  const environmentCredentials = pickEnvironmentAppleCredentials(environment);

  const hasEnvironmentCredentials = environmentCredentials != null;

  if (hasEnvironmentCredentials) {
    return environmentCredentials;
  }

  const stored = await getKeychainSecret(runner, 'apple');

  const hasStoredCredentials = stored != null;

  if (!hasStoredCredentials) {
    throw new Error(
      'No Apple key. Run launch init, or set LAUNCH_APPLE_KEY_ID, LAUNCH_APPLE_ISSUER_ID and LAUNCH_APPLE_PRIVATE_KEY.',
    );
  }

  return parseAppleCredentials(stored);
}

export async function saveAppleCredentials(
  credentials: AppleCredentials,
  runner: KeychainRunner = macosKeychainRunner,
): Promise<void> {
  await saveKeychainSecret(runner, 'apple', JSON.stringify(credentials));
}

export async function loadGoogleCredentials(
  packageName: string,
  runner: KeychainRunner = macosKeychainRunner,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<string> {
  const serviceAccountKey = await findGoogleServiceAccountKey(packageName, runner, environment);

  const hasServiceAccountKey = serviceAccountKey != null && serviceAccountKey.length > 0;

  if (!hasServiceAccountKey) {
    throw new Error(
      `No Play service account for ${packageName}. Run launch init, or set LAUNCH_GOOGLE_SERVICE_ACCOUNT.`,
    );
  }

  requireFields(parseDocument(serviceAccountKey, 'Play service account'), 'Play service account');

  return serviceAccountKey;
}

export async function saveGoogleCredentials(
  packageName: string,
  serviceAccountKey: string,
  runner: KeychainRunner = macosKeychainRunner,
): Promise<void> {
  requireFields(parseDocument(serviceAccountKey, 'Play service account'), 'Play service account');
  await saveKeychainSecret(runner, `google:${packageName}`, serviceAccountKey);
}

function pickEnvironmentAppleCredentials(environment: NodeJS.ProcessEnv): AppleCredentials | null {
  const keyId = environment['LAUNCH_APPLE_KEY_ID'];
  const issuerId = environment['LAUNCH_APPLE_ISSUER_ID'];
  const privateKey = environment['LAUNCH_APPLE_PRIVATE_KEY'];
  const hasKeyId = keyId != null && keyId.length > 0;
  const hasIssuerId = issuerId != null && issuerId.length > 0;
  const hasPrivateKey = privateKey != null && privateKey.length > 0;
  const hasAllEnvironmentCredentials = hasKeyId && hasIssuerId && hasPrivateKey;

  if (!hasAllEnvironmentCredentials) {
    return null;
  }

  return { keyId, issuerId, privateKey };
}

export function parseAppleCredentials(savedCredentials: string): AppleCredentials {
  const fields = requireFields(parseDocument(savedCredentials, 'Apple key'), 'Apple key');
  const keyId = pickString(fields, 'keyId');
  const issuerId = pickString(fields, 'issuerId');
  const privateKey = pickString(fields, 'privateKey');

  const hasKeyId = keyId != null;

  if (!hasKeyId) {
    throw new Error('The stored Apple key needs keyId.');
  }

  const hasIssuerId = issuerId != null;

  if (!hasIssuerId) {
    throw new Error('The stored Apple key needs issuerId.');
  }

  const hasPrivateKey = privateKey != null;

  if (!hasPrivateKey) {
    throw new Error('The stored Apple key needs privateKey.');
  }

  return { keyId, issuerId, privateKey };
}

async function findGoogleServiceAccountKey(
  packageName: string,
  runner: KeychainRunner,
  environment: NodeJS.ProcessEnv,
): Promise<string | null> {
  const environmentServiceAccountKey = environment['LAUNCH_GOOGLE_SERVICE_ACCOUNT'];

  const hasEnvironmentServiceAccountKey =
    environmentServiceAccountKey != null && environmentServiceAccountKey.length > 0;

  if (hasEnvironmentServiceAccountKey) {
    return environmentServiceAccountKey;
  }

  return getKeychainSecret(runner, `google:${packageName}`);
}

/** The Play upload key that signs the app bundle before Google re-signs it for users. */
export interface UploadKeystore {
  /** The keystore file, base64. */
  keystore: string;
  storePassword: string;
  keyAlias: string;
  keyPassword: string;
}

export interface FoundUploadKeystore {
  uploadKeystore: UploadKeystore;
  storedIn: 'environment' | 'keychain';
}

/**
 * The upload keystore from the LAUNCH_ANDROID_UPLOAD_* variables on CI, or the keychain,
 * or null when neither has one and Gradle signs with the project's own signing setup.
 */
export async function loadUploadKeystore(
  packageName: string,
  runner: KeychainRunner = macosKeychainRunner,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<FoundUploadKeystore | null> {
  const environmentKeystore = pickEnvironmentUploadKeystore(environment);
  const hasEnvironmentKeystore = environmentKeystore != null;

  if (hasEnvironmentKeystore) {
    return { uploadKeystore: environmentKeystore, storedIn: 'environment' };
  }

  // A Linux CI machine has no keychain; without the variables it builds as before.
  const isKeychainOutOfReach = runner == macosKeychainRunner && process.platform != 'darwin';

  if (isKeychainOutOfReach) {
    return null;
  }

  const storedKeystore = await getKeychainSecret(runner, getUploadKeystoreAccount(packageName));
  const hasStoredKeystore = storedKeystore != null;

  if (!hasStoredKeystore) {
    return null;
  }

  return { uploadKeystore: parseUploadKeystore(storedKeystore), storedIn: 'keychain' };
}

export async function saveUploadKeystore(
  packageName: string,
  uploadKeystore: UploadKeystore,
  runner: KeychainRunner = macosKeychainRunner,
): Promise<void> {
  await saveKeychainSecret(
    runner,
    getUploadKeystoreAccount(packageName),
    JSON.stringify(uploadKeystore),
  );
}

function getUploadKeystoreAccount(packageName: string): string {
  return `android:${packageName}:upload-keystore`;
}

function pickEnvironmentUploadKeystore(environment: NodeJS.ProcessEnv): UploadKeystore | null {
  const keystore = environment['LAUNCH_ANDROID_UPLOAD_KEYSTORE'];
  const hasKeystore = keystore != null && keystore.length > 0;

  if (!hasKeystore) {
    return null;
  }

  return pairKeystoreWithEnvironmentPasswords(keystore, environment);
}

/**
 * The keystore file with its passwords and alias from LAUNCH_ANDROID_UPLOAD_KEYSTORE_PASSWORD,
 * LAUNCH_ANDROID_UPLOAD_KEY_ALIAS, and LAUNCH_ANDROID_UPLOAD_KEY_PASSWORD, which falls back
 * to the store password.
 */
export function pairKeystoreWithEnvironmentPasswords(
  keystore: string,
  environment: NodeJS.ProcessEnv = process.env,
): UploadKeystore {
  const storePassword = environment['LAUNCH_ANDROID_UPLOAD_KEYSTORE_PASSWORD'];
  const keyAlias = environment['LAUNCH_ANDROID_UPLOAD_KEY_ALIAS'];
  const hasStorePassword = storePassword != null && storePassword.length > 0;
  const hasKeyAlias = keyAlias != null && keyAlias.length > 0;
  const isKeystoreIncomplete = !hasStorePassword || !hasKeyAlias;

  if (isKeystoreIncomplete) {
    throw new Error(
      'The upload keystore needs LAUNCH_ANDROID_UPLOAD_KEYSTORE_PASSWORD and LAUNCH_ANDROID_UPLOAD_KEY_ALIAS.',
    );
  }

  let keyPassword = storePassword;
  const environmentKeyPassword = environment['LAUNCH_ANDROID_UPLOAD_KEY_PASSWORD'];
  const hasKeyPassword = environmentKeyPassword != null && environmentKeyPassword.length > 0;

  if (hasKeyPassword) {
    keyPassword = environmentKeyPassword;
  }

  return { keystore, storePassword, keyAlias, keyPassword };
}

function parseUploadKeystore(storedKeystore: string): UploadKeystore {
  const fields = requireFields(
    parseDocument(storedKeystore, 'Android upload keystore'),
    'Android upload keystore',
  );
  const keystore = pickString(fields, 'keystore');
  const storePassword = pickString(fields, 'storePassword');
  const keyAlias = pickString(fields, 'keyAlias');
  const keyPassword = pickString(fields, 'keyPassword');
  const isKeystoreComplete =
    keystore != null && storePassword != null && keyAlias != null && keyPassword != null;

  if (!isKeystoreComplete) {
    throw new Error(
      'The stored Android upload keystore needs keystore, storePassword, keyAlias, and keyPassword.',
    );
  }

  return { keystore, storePassword, keyAlias, keyPassword };
}

/** The App Review demo account password, from LAUNCH_APPLE_DEMO_ACCOUNT_PASSWORD or the keychain. */
export async function loadDemoAccountPassword(
  bundleId: string,
  runner: KeychainRunner = macosKeychainRunner,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<string | null> {
  const environmentPassword = environment['LAUNCH_APPLE_DEMO_ACCOUNT_PASSWORD'];
  const hasEnvironmentPassword = environmentPassword != null && environmentPassword.length > 0;

  if (hasEnvironmentPassword) {
    return environmentPassword;
  }

  return getKeychainSecret(runner, `apple:demo-account-password:${bundleId}`);
}

export async function getKeychainSecret(
  runner: KeychainRunner,
  account: string,
): Promise<string | null> {
  try {
    const securityCommand = await runner.run('security', [
      'find-generic-password',
      '-s',
      KEYCHAIN_SERVICE,
      '-a',
      account,
      '-w',
    ]);

    return decodeSecret(securityCommand.stdout);
  } catch (error) {
    const isSecretMissing = pickCommandExitCode(error) == KEYCHAIN_SECRET_MISSING_EXIT_CODE;

    if (isSecretMissing) {
      return null;
    }

    throw new Error(`Could not read ${account} from the keychain.`, { cause: error });
  }
}

export async function saveKeychainSecret(
  runner: KeychainRunner,
  account: string,
  secret: string,
): Promise<void> {
  const encoded = Buffer.from(secret, 'utf8').toString('base64');

  try {
    await runner.run('security', [
      'add-generic-password',
      '-s',
      KEYCHAIN_SERVICE,
      '-a',
      account,
      '-w',
      encoded,
      '-U',
    ]);
  } catch (error) {
    throw new Error(`Could not save ${account} in the keychain.`, { cause: error });
  }
}

function decodeSecret(stdout: string): string {
  let storedSecret = stdout;
  const hasTrailingNewline = stdout.endsWith('\n');

  if (hasTrailingNewline) {
    // `security` appends one newline after the secret; drop only that byte.
    storedSecret = stdout.slice(0, -1);
  }

  // A JSON object saved without base64 encoding starts with a brace.
  const isUnencodedSecret = storedSecret.startsWith('{');

  if (isUnencodedSecret) {
    return storedSecret;
  }

  return Buffer.from(storedSecret, 'base64').toString('utf8');
}
