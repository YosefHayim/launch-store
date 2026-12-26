import { parseDocument, requireFields, pickString } from '#src/unknown-fields';
import {
  type KeychainRunner,
  macosKeychainRunner,
  getKeychainSecret,
  saveKeychainSecret,
} from '#src/keychain';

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

  if (environmentKeystore != null) {
    return { uploadKeystore: environmentKeystore, storedIn: 'environment' };
  }

  // A Linux CI machine has no keychain; without the variables it builds as before.
  const isKeychainOutOfReach = runner == macosKeychainRunner && process.platform != 'darwin';

  if (isKeychainOutOfReach) {
    return null;
  }

  const storedKeystore = await getKeychainSecret(runner, getUploadKeystoreAccount(packageName));

  if (storedKeystore == null) {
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
