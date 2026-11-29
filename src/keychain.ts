// Secrets live in the macOS keychain, or in env vars on CI.
//
// `security -w` takes the value as an argument, so the base64 secret is briefly
// visible in the process list. That is the same trade-off the previous CLI
// made; use env vars on shared machines.

import { CommandError, systemRunner } from './process.ts';
import type { AppleCredentials } from './types.ts';
import { readJson, readObject, readText } from './values.ts';

const SERVICE = 'launch';
const ITEM_NOT_FOUND = 44;

export interface SecretRunner {
  run(command: string, args: readonly string[]): Promise<{ stdout: string; stderr: string }>;
}

export const systemSecretRunner: SecretRunner = {
  run(command, args) {
    if (process.platform != 'darwin') {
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

  if (fromEnv != null) {
    return fromEnv;
  }

  const stored = await readRawItem(runner, 'apple');

  if (stored == null) {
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

  if (value == null || value.length == 0) {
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
  const keyIdPresent = keyId != null && keyId.length > 0;
  const issuerIdPresent = issuerId != null && issuerId.length > 0;
  const privateKeyPresent = privateKey != null && privateKey.length > 0;

  if (!keyIdPresent || !issuerIdPresent || !privateKeyPresent) {
    return null;
  }

  return { keyId, issuerId, privateKey };
}

function readAppleFromJson(text: string): AppleCredentials {
  const fields = readObject(readJson(text, 'Apple key'), 'Apple key');
  const keyId = readText(fields, 'keyId');
  const issuerId = readText(fields, 'issuerId');
  const privateKey = readText(fields, 'privateKey');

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

async function readGoogleValue(
  packageName: string,
  runner: SecretRunner,
  env: NodeJS.ProcessEnv,
): Promise<string | null> {
  const serviceAccountFromEnv = env['LAUNCH_GOOGLE_SERVICE_ACCOUNT'];

  if (serviceAccountFromEnv == null) {
    return readRawItem(runner, `google:${packageName}`);
  }

  if (serviceAccountFromEnv.length == 0) {
    return readRawItem(runner, `google:${packageName}`);
  }

  return serviceAccountFromEnv;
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
    if (error instanceof CommandError && error.exitCode == ITEM_NOT_FOUND) {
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
  let text = stdout;
  const hasTrailingNewline = stdout.endsWith('\n');

  if (hasTrailingNewline) {
    // `security` appends one newline after the value; drop only that byte.
    text = stdout.slice(0, -1);
  }

  if (text.startsWith('{')) {
    return text;
  }

  return Buffer.from(text, 'base64').toString('utf8');
}
