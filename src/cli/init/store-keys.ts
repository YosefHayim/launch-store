import { basename } from 'node:path';

import type { AppleCredentials } from '#src/apple/connection/token';
import { CAPITAL_LETTERS, DIGITS, hasOnlyCharacters } from '#src/character-checks';
import { getKeychainSecret, KEYCHAIN_SERVICE } from '#src/keychain';
import {
  parseAppleCredentials,
  saveAppleCredentials,
  saveGoogleCredentials,
} from '#src/store-credentials';
import { parseDocument, pickErrorMessage, pickFields, pickString } from '#src/unknown-fields';
import type { InitSession } from '#src/cli/init/session';
import { findKeyFileProblem, loadCheckedKeyFile, isPrivateKeyFile } from '#src/cli/init/key-files';

/** keepOrReplace offers to keep a saved key; replace always asks for a new key file. */
type KeyChoice = 'keepOrReplace' | 'replace';

// @see https://developer.apple.com/documentation/appstoreconnectapi/creating-api-keys-for-app-store-connect-api
export async function askAppleKey(
  session: InitSession,
  keyChoice: KeyChoice,
): Promise<AppleCredentials> {
  const ui = session.ui;
  const savedKey = await findSavedAppleKey(session);
  const canKeepSavedKey = savedKey != null && keyChoice == 'keepOrReplace';

  if (canKeepSavedKey) {
    const isSavedKeyKept = await ui.confirm(`Keep the saved Apple key (Key ID ${savedKey.keyId})?`);

    if (isSavedKeyKept) {
      return savedKey;
    }
  }

  ui.step(
    'Apple API key: App Store Connect → Users and Access → Integrations → Team Keys. Apple lets you download the .p8 file once.',
  );

  const keyPath = await ui.askFilePath(
    'Path to the App Store Connect API key (.p8 file, Tab completes)',
    async function findApiKeyFileProblem(filePath) {
      return findKeyFileProblem(filePath, findApiKeyProblem);
    },
  );
  const privateKey = await loadCheckedKeyFile(keyPath, findApiKeyProblem);
  const keyId = await ui.askQuestion(
    'Key ID (shown next to the key in App Store Connect)',
    pickKeyIdFromFileName(keyPath) ?? savedKey?.keyId ?? null,
  );
  const issuerId = await ui.askQuestion(
    'Issuer ID (shown above the list of keys)',
    savedKey?.issuerId ?? null,
  );
  const credentials: AppleCredentials = { keyId, issuerId, privateKey };

  await saveAppleCredentials(credentials, session.keychainRunner);

  ui.step(
    `Saved the Apple key in the macOS keychain.\nCheck it: security find-generic-password -s ${KEYCHAIN_SERVICE} -a apple`,
  );

  return credentials;
}

/** The Apple key saved in the keychain, or null when none is saved or it is not usable. */
export async function findSavedAppleKey(session: InitSession): Promise<AppleCredentials | null> {
  const savedKey = await getKeychainSecret(session.keychainRunner, 'apple');

  if (savedKey == null) {
    return null;
  }

  try {
    const credentials = parseAppleCredentials(savedKey);

    if (!isPrivateKeyFile(credentials.privateKey)) {
      session.ui.warn('The saved Apple key has no .p8 private key in it. Pick the .p8 file again.');

      return null;
    }

    return credentials;
  } catch (error) {
    session.ui.warn(`The saved Apple key is not usable: ${pickErrorMessage(error)}`);

    return null;
  }
}

function findApiKeyProblem(keyFile: string): string | null {
  if (!isPrivateKeyFile(keyFile)) {
    return 'That file is not a .p8 private key. It starts with -----BEGIN PRIVATE KEY-----.';
  }

  return null;
}

/** The Key ID in a file name Apple gave the key, such as BJ7439W2N6 in AuthKey_BJ7439W2N6.p8. */
function pickKeyIdFromFileName(keyPath: string): string | null {
  const fileName = basename(keyPath);
  const isAppleKeyFileName = fileName.startsWith('AuthKey_') && fileName.endsWith('.p8');

  if (!isAppleKeyFileName) {
    return null;
  }

  const keyId = fileName.slice('AuthKey_'.length, -'.p8'.length);

  if (!hasOnlyCharacters(keyId, `${CAPITAL_LETTERS}${DIGITS}`)) {
    return null;
  }

  return keyId;
}

// @see https://developers.google.com/android-publisher/getting_started#using_a_service_account
export async function askPlayKey(
  session: InitSession,
  packageName: string,
  keyChoice: KeyChoice,
): Promise<void> {
  const ui = session.ui;
  const keychainAccount = `google:${packageName}`;
  const savedKey = await getKeychainSecret(session.keychainRunner, keychainAccount);
  let savedEmail: string | null = null;

  if (savedKey != null) {
    savedEmail = pickServiceAccountEmail(savedKey);
  }

  const canKeepSavedKey = savedEmail != null && keyChoice == 'keepOrReplace';

  if (canKeepSavedKey) {
    const isSavedKeyKept = await ui.confirm(`Keep the saved Play service account (${savedEmail})?`);

    if (isSavedKeyKept) {
      return;
    }
  }

  ui.step(
    'Play service account: Google Cloud → IAM → Service accounts → Keys → Add key (JSON). Then invite its email in Play Console → Users and permissions.',
  );

  const keyPath = await ui.askFilePath(
    'Path to the Play service account key (.json file, Tab completes)',
    async function findServiceAccountFileProblem(filePath) {
      return findKeyFileProblem(filePath, findServiceAccountProblem);
    },
  );
  const serviceAccountKey = await loadCheckedKeyFile(keyPath, findServiceAccountProblem);

  await saveGoogleCredentials(packageName, serviceAccountKey, session.keychainRunner);

  ui.step(
    `Saved the Play service account ${pickServiceAccountEmail(serviceAccountKey)} in the macOS keychain.\nCheck it: security find-generic-password -s ${KEYCHAIN_SERVICE} -a ${keychainAccount}`,
  );
}

function findServiceAccountProblem(keyFile: string): string | null {
  if (pickServiceAccountEmail(keyFile) == null) {
    return 'That file is not a Google service account key. Download a JSON key from Google Cloud → IAM → Service accounts → Keys.';
  }

  return null;
}

/** The service account's email, or null when the key file is not a service account key. */
function pickServiceAccountEmail(keyFile: string): string | null {
  try {
    const keyFields = pickFields(parseDocument(keyFile, 'Play service account'));

    if (keyFields == null) {
      return null;
    }

    const isServiceAccount = keyFields['type'] == 'service_account';
    const hasPrivateKey = pickString(keyFields, 'private_key') != null;
    const isUsableKey = isServiceAccount && hasPrivateKey;

    if (!isUsableKey) {
      return null;
    }

    return pickString(keyFields, 'client_email');
  } catch {
    return null;
  }
}
