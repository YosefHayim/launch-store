import type { AppleCredentials } from '#src/apple/connection/token';
import { parseDocument, requireFields, pickString } from '#src/unknown-fields';
import {
  type KeychainRunner,
  macosKeychainRunner,
  getKeychainSecret,
  saveKeychainSecret,
} from '#src/keychain';

export async function loadAppleCredentials(
  runner: KeychainRunner = macosKeychainRunner,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<AppleCredentials> {
  const environmentCredentials = pickEnvironmentAppleCredentials(environment);

  if (environmentCredentials != null) {
    return environmentCredentials;
  }

  const stored = await getKeychainSecret(runner, 'apple');

  if (stored == null) {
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
  const hasNoEnvironmentCredentials = !hasKeyId && !hasIssuerId && !hasPrivateKey;

  if (hasNoEnvironmentCredentials) {
    return null;
  }

  if (hasKeyId && hasIssuerId && hasPrivateKey) {
    return { keyId, issuerId, privateKey };
  }

  const missingVariables: string[] = [];

  if (!hasKeyId) {
    missingVariables.push('LAUNCH_APPLE_KEY_ID');
  }

  if (!hasIssuerId) {
    missingVariables.push('LAUNCH_APPLE_ISSUER_ID');
  }

  if (!hasPrivateKey) {
    missingVariables.push('LAUNCH_APPLE_PRIVATE_KEY');
  }

  throw new Error(
    `The Apple key in the environment is incomplete. Missing: ${missingVariables.join(', ')}. Set all three LAUNCH_APPLE_* variables, or none to use the key saved by launch init.`,
  );
}

export function parseAppleCredentials(savedCredentials: string): AppleCredentials {
  const fields = requireFields(parseDocument(savedCredentials, 'Apple key'), 'Apple key');
  const keyId = pickString(fields, 'keyId');
  const issuerId = pickString(fields, 'issuerId');
  const privateKey = pickString(fields, 'privateKey');

  if (keyId == null) {
    throw new Error('The stored Apple key needs keyId.');
  }

  if (issuerId == null) {
    throw new Error('The stored Apple key needs issuerId.');
  }

  if (privateKey == null) {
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
