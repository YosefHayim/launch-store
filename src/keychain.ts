// Secrets live in the macOS keychain, or in env vars on CI.
//
// A secret reaches `security` on stdin through its interactive mode (`security -i`), never as
// a command argument, so other processes cannot see it in the process list.

import { randomUUID } from 'node:crypto';

import { DIGITS, hasOnlyCharacters, LETTERS } from '#src/character-checks';
import {
  type CommandRunSettings,
  type CommandStreams,
  childProcessRunner,
  pickCommandExitCode,
} from '#src/command-runner';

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
    if (process.platform != 'darwin') {
      throw new Error('The keychain needs macOS. Use the LAUNCH_* environment variables instead.');
    }

    return childProcessRunner.run(command, commandArguments, runSettings);
  },
};

/** The secret saved under the account, or null when the keychain has none. */
export async function getKeychainSecret(
  runner: KeychainRunner,
  account: string,
): Promise<string | null> {
  const storedSecret = await findStoredSecret(runner, account);

  if (storedSecret == null) {
    return null;
  }

  if (storedSecret.startsWith(ENCODED_SECRET_PREFIX)) {
    return decodeBase64(storedSecret.slice(ENCODED_SECRET_PREFIX.length));
  }

  if (!storedSecret.startsWith(SECRET_PARTS_PREFIX)) {
    // Saved by hand or by an older Launch, so it is the plain secret.
    return storedSecret;
  }

  const savedParts = parseSecretPartsMarker(storedSecret);

  if (savedParts == null) {
    throw new Error(`The keychain item ${account} has a broken part list. Run launch init again.`);
  }

  const encodedParts: string[] = [];

  for (let partNumber = 1; partNumber <= savedParts.partCount; partNumber += 1) {
    const partAccount = getSecretPartAccount(account, savedParts.saveId, partNumber);
    // biome-ignore lint/performance/noAwaitInLoops: one part at a time, so a missing part stops at a known part.
    const encodedPart = await findStoredSecret(runner, partAccount);

    if (encodedPart == null) {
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

  if (encodedSecret.length <= SECRET_PART_LENGTH) {
    await saveStoredSecret(runner, account, `${ENCODED_SECRET_PREFIX}${encodedSecret}`);
  } else {
    await saveSecretInParts(runner, account, encodedSecret);
  }

  if (previousParts != null) {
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

  if (encodedParts.length > SECRET_PART_LIMIT) {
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

  if (storedSecret == null) {
    return null;
  }

  return parseSecretPartsMarker(storedSecret);
}

/** Reads the account item of a secret saved in parts: parts:<save ID>:<part count>. */
function parseSecretPartsMarker(storedSecret: string): SavedSecretParts | null {
  if (!storedSecret.startsWith(SECRET_PARTS_PREFIX)) {
    return null;
  }

  const marker = storedSecret.slice(SECRET_PARTS_PREFIX.length);
  const [saveId = '', partCount = '', ...unexpectedParts] = marker.split(':');
  const isSaveId = hasOnlyCharacters(saveId, `${DIGITS}abcdef-`);
  const isPartCount = hasOnlyCharacters(partCount, DIGITS) && !partCount.startsWith('0');
  const isPartsMarker = isSaveId && isPartCount && unexpectedParts.length == 0;

  if (!isPartsMarker) {
    return null;
  }

  const savedPartCount = Number(partCount);

  if (savedPartCount > SECRET_PART_LIMIT) {
    return null;
  }

  return { saveId, partCount: savedPartCount };
}

function getSecretPartAccount(account: string, saveId: string, partNumber: number): string {
  return `${account}:${saveId}:part-${partNumber}`;
}

/** The keychain item as `security` stores it, without the newline it prints after it. */
async function findStoredSecret(runner: KeychainRunner, account: string): Promise<string | null> {
  assertKeychainAccount(account);

  try {
    const securityCommand = await runner.run(
      SECURITY_TOOL_PATH,
      ['find-generic-password', '-s', KEYCHAIN_SERVICE, '-a', account, '-w'],
      { printsSecret: true },
    );
    const hasTrailingNewline = securityCommand.stdout.endsWith('\n');

    if (hasTrailingNewline) {
      return securityCommand.stdout.slice(0, -1);
    }

    return securityCommand.stdout;
  } catch (error) {
    if (pickCommandExitCode(error) == KEYCHAIN_SECRET_MISSING_EXIT_CODE) {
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

  if (saveCommandLine.length > SECURITY_LINE_LIMIT) {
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
    if (pickCommandExitCode(error) == KEYCHAIN_SECRET_MISSING_EXIT_CODE) {
      return;
    }

    throw new Error(`Could not delete ${account} from the keychain.`, { cause: error });
  }
}

/** Allows no space or quote, which `security -i` would read as the start of another argument. */
function assertKeychainAccount(account: string): void {
  if (!hasOnlyCharacters(account, `${LETTERS}${DIGITS}._:-`)) {
    throw new Error(
      `The keychain account ${JSON.stringify(account)} may only use letters, digits, dots, underscores, colons, and dashes.`,
    );
  }
}

function decodeBase64(encodedSecret: string): string {
  return Buffer.from(encodedSecret, 'base64').toString('utf8');
}
