// Secrets live in the macOS keychain, or in env vars on CI.
//
// A secret reaches `security` on stdin through its interactive mode (`security -i`), never as
// a command argument, so other processes cannot see it in the process list.

import { randomUUID } from 'node:crypto';

import {
  type CommandRunSettings,
  type CommandStreams,
  childProcessRunner,
  pickCommandExitCode,
} from '#src/command-runner';
import type { AppleCredentials } from '#src/apple/client';
import { parseDocument, requireFields, pickString } from '#src/unknown-fields';

/** The keychain service name every Launch secret is saved under. */
export const KEYCHAIN_SERVICE = 'launch';
/** The full path, so a `security` earlier on PATH can never receive a secret. */
export const SECURITY_TOOL_PATH = '/usr/bin/security';
const KEYCHAIN_SECRET_MISSING_EXIT_CODE = 44;
// `security -i` cuts each command line at 4096 bytes, so a longer secret is saved in parts.
const SECRET_PART_LENGTH = 3000;
// 64 parts hold about 140 KB, far above any key or keystore, and keep a damaged part list from starting thousands of `security` runs.
const SECRET_PART_LIMIT = 64;
const SECURITY_LINE_LIMIT = 4000;
// A whole secret saved by Launch starts with this prefix; any other item is the plain secret.
const ENCODED_SECRET_PREFIX = 'b64:';
// The first keychain item of a secret saved in parts names the save ID and the part count.
const SECRET_PARTS_PREFIX = 'parts:';

export interface KeychainRunner {
  run(
    command: string,
    commandArguments: readonly string[],
    runSettings?: CommandRunSettings,
  ): Promise<CommandStreams>;
}

export const macosKeychainRunner: KeychainRunner = {
  run(command, commandArguments, runSettings) {
    const isMacOs = process.platform == 'darwin';

    if (!isMacOs) {
      throw new Error('The keychain needs macOS. Use the LAUNCH_* environment variables instead.');
    }

    return childProcessRunner.run(command, commandArguments, runSettings);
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

/** The secret saved under the account, or null when the keychain has none. */
export async function getKeychainSecret(
  runner: KeychainRunner,
  account: string,
): Promise<string | null> {
  const storedSecret = await findStoredSecret(runner, account);
  const hasStoredSecret = storedSecret != null;

  if (!hasStoredSecret) {
    return null;
  }

  const isEncodedSecret = storedSecret.startsWith(ENCODED_SECRET_PREFIX);

  if (isEncodedSecret) {
    return decodeBase64(storedSecret.slice(ENCODED_SECRET_PREFIX.length));
  }

  const isSecretInParts = storedSecret.startsWith(SECRET_PARTS_PREFIX);

  if (!isSecretInParts) {
    // Saved by hand or by an older Launch, so it is the plain secret.
    return storedSecret;
  }

  const savedParts = parseSecretPartsMarker(storedSecret);
  const hasSavedParts = savedParts != null;

  if (!hasSavedParts) {
    throw new Error(`The keychain item ${account} has a broken part list. Run launch init again.`);
  }

  const encodedParts: string[] = [];

  for (let partNumber = 1; partNumber <= savedParts.partCount; partNumber += 1) {
    const partAccount = getSecretPartAccount(account, savedParts.saveId, partNumber);
    // biome-ignore lint/performance/noAwaitInLoops: one part at a time, so a missing part stops at a known part.
    const encodedPart = await findStoredSecret(runner, partAccount);
    const hasEncodedPart = encodedPart != null;

    if (!hasEncodedPart) {
      throw new Error(`The keychain is missing ${partAccount}. Run launch init again.`);
    }

    encodedParts.push(encodedPart);
  }

  return decodeBase64(encodedParts.join(''));
}

/**
 * Saves the secret base64-encoded. A secret too long for one `security -i` line is saved in
 * numbered parts under a new save ID, and the account item then names that save ID and the part
 * count. The account item changes last, so a save that stops partway leaves the old secret whole.
 */
export async function saveKeychainSecret(
  runner: KeychainRunner,
  account: string,
  secret: string,
): Promise<void> {
  const previousParts = await findSavedSecretParts(runner, account);
  const encodedSecret = Buffer.from(secret, 'utf8').toString('base64');
  const isShortSecret = encodedSecret.length <= SECRET_PART_LENGTH;

  if (isShortSecret) {
    await saveStoredSecret(runner, account, `${ENCODED_SECRET_PREFIX}${encodedSecret}`);
  } else {
    await saveSecretInParts(runner, account, encodedSecret);
  }

  const hasPreviousParts = previousParts != null;

  if (hasPreviousParts) {
    await deleteSecretParts(runner, account, previousParts);
  }
}

interface SavedSecretParts {
  saveId: string;
  partCount: number;
}

async function saveSecretInParts(
  runner: KeychainRunner,
  account: string,
  encodedSecret: string,
): Promise<void> {
  const saveId = randomUUID();
  const encodedParts: string[] = [];

  for (let partStart = 0; partStart < encodedSecret.length; partStart += SECRET_PART_LENGTH) {
    encodedParts.push(encodedSecret.slice(partStart, partStart + SECRET_PART_LENGTH));
  }

  const isOverPartLimit = encodedParts.length > SECRET_PART_LIMIT;

  if (isOverPartLimit) {
    throw new Error(`The secret for ${account} is too large to save in the keychain.`);
  }

  for (const [partIndex, encodedPart] of encodedParts.entries()) {
    const partAccount = getSecretPartAccount(account, saveId, partIndex + 1);
    // biome-ignore lint/performance/noAwaitInLoops: one part at a time, so a failure stops at a known part.
    await saveStoredSecret(runner, partAccount, encodedPart);
  }

  await saveStoredSecret(runner, account, `${SECRET_PARTS_PREFIX}${saveId}:${encodedParts.length}`);
}

/** The parts the account item points to now, or null when it holds a whole secret or nothing. */
async function findSavedSecretParts(
  runner: KeychainRunner,
  account: string,
): Promise<SavedSecretParts | null> {
  const storedSecret = await findStoredSecret(runner, account);
  const hasStoredSecret = storedSecret != null;

  if (!hasStoredSecret) {
    return null;
  }

  return parseSecretPartsMarker(storedSecret);
}

// Matches the account item of a secret saved in parts: parts:<save ID>:<part count>.
const secretPartsMarkerPattern = /^parts:([0-9a-f-]+):([1-9][0-9]*)$/;

function parseSecretPartsMarker(storedSecret: string): SavedSecretParts | null {
  const markerParts = secretPartsMarkerPattern.exec(storedSecret);
  const isPartsMarker = markerParts != null;

  if (!isPartsMarker) {
    return null;
  }

  const [, saveId, partCount] = markerParts;
  const savedPartCount = Number(partCount);
  const isOverPartLimit = savedPartCount > SECRET_PART_LIMIT;

  if (isOverPartLimit) {
    return null;
  }

  return { saveId: String(saveId), partCount: savedPartCount };
}

function getSecretPartAccount(account: string, saveId: string, partNumber: number): string {
  return `${account}:${saveId}:part-${partNumber}`;
}

/** The keychain item as `security` stores it, without the newline it prints after it. */
async function findStoredSecret(runner: KeychainRunner, account: string): Promise<string | null> {
  assertKeychainAccount(account);

  try {
    const securityCommand = await runner.run(SECURITY_TOOL_PATH, [
      'find-generic-password',
      '-s',
      KEYCHAIN_SERVICE,
      '-a',
      account,
      '-w',
    ]);
    const hasTrailingNewline = securityCommand.stdout.endsWith('\n');

    if (hasTrailingNewline) {
      return securityCommand.stdout.slice(0, -1);
    }

    return securityCommand.stdout;
  } catch (error) {
    const isSecretMissing = pickCommandExitCode(error) == KEYCHAIN_SECRET_MISSING_EXIT_CODE;

    if (isSecretMissing) {
      return null;
    }

    throw new Error(`Could not read ${account} from the keychain.`, { cause: error });
  }
}

/** Sends the save command on stdin, so the secret never shows in the process list. */
async function saveStoredSecret(
  runner: KeychainRunner,
  account: string,
  storedSecret: string,
): Promise<void> {
  assertKeychainAccount(account);

  const saveCommandLine = `add-generic-password -s ${KEYCHAIN_SERVICE} -a ${account} -w ${storedSecret} -U`;
  const isLineTooLong = saveCommandLine.length > SECURITY_LINE_LIMIT;

  if (isLineTooLong) {
    throw new Error(`The keychain item ${account} is too long to save.`);
  }

  try {
    await runner.run(SECURITY_TOOL_PATH, ['-i'], { stdin: `${saveCommandLine}\n` });
  } catch (error) {
    throw new Error(`Could not save ${account} in the keychain.`, { cause: error });
  }
}

/** Deletes the parts of an earlier save; a part already gone is skipped. */
async function deleteSecretParts(
  runner: KeychainRunner,
  account: string,
  savedParts: SavedSecretParts,
): Promise<void> {
  const partNumbers = Array.from(
    { length: savedParts.partCount },
    function getPartNumber(_, partIndex) {
      return partIndex + 1;
    },
  );

  await Promise.all(
    partNumbers.map(function deleteSecretPart(partNumber) {
      return deleteStoredSecret(
        runner,
        getSecretPartAccount(account, savedParts.saveId, partNumber),
      );
    }),
  );
}

async function deleteStoredSecret(runner: KeychainRunner, account: string): Promise<void> {
  assertKeychainAccount(account);

  try {
    await runner.run(SECURITY_TOOL_PATH, [
      'delete-generic-password',
      '-s',
      KEYCHAIN_SERVICE,
      '-a',
      account,
    ]);
  } catch (error) {
    const isSecretMissing = pickCommandExitCode(error) == KEYCHAIN_SECRET_MISSING_EXIT_CODE;

    if (isSecretMissing) {
      return;
    }

    throw new Error(`Could not delete ${account} from the keychain.`, { cause: error });
  }
}

// Letters, digits, dots, underscores, colons, and dashes only: no space or quote that
// `security -i` would read as the start of another argument.
const keychainAccountPattern = /^[A-Za-z0-9._:-]+$/;

function assertKeychainAccount(account: string): void {
  const isSafeAccount = keychainAccountPattern.test(account);

  if (!isSafeAccount) {
    throw new Error(
      `The keychain account ${JSON.stringify(account)} may only use letters, digits, dots, underscores, colons, and dashes.`,
    );
  }
}

function decodeBase64(encodedSecret: string): string {
  return Buffer.from(encodedSecret, 'base64').toString('utf8');
}
