// Secrets live in the macOS keychain, or in env vars on CI.
//
// `security -w` takes the value as an argument, so the base64 secret is briefly
// visible in the process list. That is the same trade-off the previous CLI
// made; use env vars on shared machines.

import { commandExitCode, systemRunner } from './command-runner.ts';
import type { AppleCredentials } from './apple/client.ts';
import { readJson, readObject, readText } from './unknown-fields.ts';

const SERVICE = 'launch';
const ITEM_NOT_FOUND = 44;

export interface SecretRunner {
  run(command: string, args: readonly string[]): Promise<{ stdout: string; stderr: string }>;
}

export const systemSecretRunner: SecretRunner = {
  run(command, args) {
    const isMacOs = process.platform == 'darwin';

    if (!isMacOs) {
      throw new Error('The keychain needs macOS. Use the LAUNCH_* environment variables instead.');
    }

    return systemRunner.run(command, args);
  },
};

export async function readAppleCredentials(
  runner: SecretRunner = systemSecretRunner,
  env: NodeJS.ProcessEnv = process.env,
): Promise<AppleCredentials> {
  const fromEnv = readAppleFromEnv(env);

  const hasEnvCredentials = fromEnv != null;

  if (hasEnvCredentials) {
    return fromEnv;
  }

  const stored = await readRawItem(runner, 'apple');

  const hasStoredCredentials = stored != null;

  if (!hasStoredCredentials) {
    throw new Error(
      'No Apple key. Run launch init, or set LAUNCH_APPLE_KEY_ID, LAUNCH_APPLE_ISSUER_ID and LAUNCH_APPLE_PRIVATE_KEY.',
    );
  }

  return readAppleFromJson(stored);
}

export async function saveAppleCredentials(
  credentials: AppleCredentials,
  runner: SecretRunner = systemSecretRunner,
): Promise<void> {
  await writeRawItem(runner, 'apple', JSON.stringify(credentials));
}

export async function readGoogleCredentials(
  packageName: string,
  runner: SecretRunner = systemSecretRunner,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string> {
  const value = await readGoogleValue(packageName, runner, env);

  const hasServiceAccountKey = value != null && value.length > 0;

  if (!hasServiceAccountKey) {
    throw new Error(
      `No Play service account for ${packageName}. Run launch init, or set LAUNCH_GOOGLE_SERVICE_ACCOUNT.`,
    );
  }

  readObject(readJson(value, 'Play service account'), 'Play service account');

  return value;
}

export async function saveGoogleCredentials(
  packageName: string,
  serviceAccountJson: string,
  runner: SecretRunner = systemSecretRunner,
): Promise<void> {
  readObject(readJson(serviceAccountJson, 'Play service account'), 'Play service account');
  await writeRawItem(runner, `google:${packageName}`, serviceAccountJson);
}

function readAppleFromEnv(env: NodeJS.ProcessEnv): AppleCredentials | null {
  const keyId = env['LAUNCH_APPLE_KEY_ID'];
  const issuerId = env['LAUNCH_APPLE_ISSUER_ID'];
  const privateKey = env['LAUNCH_APPLE_PRIVATE_KEY'];
  const hasKeyId = keyId != null && keyId.length > 0;
  const hasIssuerId = issuerId != null && issuerId.length > 0;
  const hasPrivateKey = privateKey != null && privateKey.length > 0;
  const hasAllEnvCredentials = hasKeyId && hasIssuerId && hasPrivateKey;

  if (!hasAllEnvCredentials) {
    return null;
  }

  return { keyId, issuerId, privateKey };
}

function readAppleFromJson(text: string): AppleCredentials {
  const fields = readObject(readJson(text, 'Apple key'), 'Apple key');
  const keyId = readText(fields, 'keyId');
  const issuerId = readText(fields, 'issuerId');
  const privateKey = readText(fields, 'privateKey');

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

async function readGoogleValue(
  packageName: string,
  runner: SecretRunner,
  env: NodeJS.ProcessEnv,
): Promise<string | null> {
  const serviceAccountFromEnv = env['LAUNCH_GOOGLE_SERVICE_ACCOUNT'];

  const hasServiceAccountInEnv = serviceAccountFromEnv != null && serviceAccountFromEnv.length > 0;

  if (hasServiceAccountInEnv) {
    return serviceAccountFromEnv;
  }

  return readRawItem(runner, `google:${packageName}`);
}

export async function readRawItem(runner: SecretRunner, account: string): Promise<string | null> {
  try {
    const result = await runner.run('security', [
      'find-generic-password',
      '-s',
      SERVICE,
      '-a',
      account,
      '-w',
    ]);

    return decodeSecret(result.stdout);
  } catch (error) {
    const isItemMissing = commandExitCode(error) == ITEM_NOT_FOUND;

    if (isItemMissing) {
      return null;
    }

    throw new Error(`Could not read ${account} from the keychain.`, { cause: error });
  }
}

export async function writeRawItem(
  runner: SecretRunner,
  account: string,
  secret: string,
): Promise<void> {
  const encoded = Buffer.from(secret, 'utf8').toString('base64');

  try {
    await runner.run('security', [
      'add-generic-password',
      '-s',
      SERVICE,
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
