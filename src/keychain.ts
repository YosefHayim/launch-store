// Secrets live in the macOS keychain, or in env vars on CI.
//
// `security -w` takes the value as an argument, so the base64 secret is briefly
// visible in the process list. That is the same trade-off the previous CLI
// made; use env vars on shared machines.

import type { AppleCredentials } from './types.ts';

const SERVICE = 'launch';
const ITEM_NOT_FOUND = 44;

export interface SecretRunner {
  run(command: string, args: readonly string[]): Promise<{ stdout: string; stderr: string }>;
}

export const systemSecretRunner: SecretRunner = {
  async run(command, args) {
    if (process.platform !== 'darwin') {
      throw new Error('The keychain needs macOS. Use the LAUNCH_* environment variables instead.');
    }

    const { spawn } = await import('node:child_process');

    return new Promise(function settle(resolve, reject) {
      const child = spawn(command, [...args]);
      let stdout = '';
      let stderr = '';

      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', function collectOut(chunk: string): void {
        stdout += chunk;
      });
      child.stderr.on('data', function collectErr(chunk: string): void {
        stderr += chunk;
      });
      child.once('error', reject);
      child.once('close', function finish(code: number | null): void {
        if (code !== 0) {
          const error = new Error(
            `${command} exited ${String(code)}. ${stderr.trim()}`,
          ) as Error & {
            exitCode: number | null;
          };
          error.exitCode = code;
          reject(error);
          return;
        }
        resolve({ stdout, stderr });
      });
    });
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
  const fromEnv = env['LAUNCH_GOOGLE_SERVICE_ACCOUNT'];
  const value =
    fromEnv != null && fromEnv.length > 0
      ? fromEnv
      : await readRawItem(runner, `google:${packageName}`);

  if (value == null || value.length === 0) {
    throw new Error(
      `No Play service account for ${packageName}. Run launch init, or set LAUNCH_GOOGLE_SERVICE_ACCOUNT.`,
    );
  }

  readJsonObject(value, 'Play service account');

  return value;
}

export async function saveGoogleCredentials(
  packageName: string,
  serviceAccountJson: string,
  runner: SecretRunner = systemSecretRunner,
): Promise<void> {
  readJsonObject(serviceAccountJson, 'Play service account');
  await writeRawItem(runner, `google:${packageName}`, serviceAccountJson);
}

function readAppleFromEnv(env: NodeJS.ProcessEnv): AppleCredentials | null {
  const keyId = env['LAUNCH_APPLE_KEY_ID'];
  const issuerId = env['LAUNCH_APPLE_ISSUER_ID'];
  const privateKey = env['LAUNCH_APPLE_PRIVATE_KEY'];
  const isComplete =
    keyId != null &&
    keyId.length > 0 &&
    issuerId != null &&
    issuerId.length > 0 &&
    privateKey != null &&
    privateKey.length > 0;

  if (!isComplete) {
    return null;
  }

  return { keyId, issuerId, privateKey };
}

function readAppleFromJson(text: string): AppleCredentials {
  const record = readJsonObject(text, 'Apple key');
  const keyId = readField(record, 'keyId');
  const issuerId = readField(record, 'issuerId');
  const privateKey = readField(record, 'privateKey');

  return { keyId, issuerId, privateKey };
}

function readField(record: Record<string, unknown>, name: string): string {
  const value = record[name];

  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`The stored Apple key needs ${name}.`);
  }

  return value;
}

function readJsonObject(text: string, label: string): Record<string, unknown> {
  let parsed: unknown;

  try {
    parsed = JSON.parse(text) as unknown;
  } catch (error) {
    throw new Error(`${label} is not valid JSON.`, { cause: error });
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${label} must be a JSON object.`);
  }

  return parsed as Record<string, unknown>;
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
    const exitCode = readExitCode(error);

    if (exitCode === ITEM_NOT_FOUND) {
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
  const text = stdout.endsWith('\n') ? stdout.slice(0, -1) : stdout;
  const isLegacyJson = text.startsWith('{');

  if (isLegacyJson) {
    return text;
  }

  return Buffer.from(text, 'base64').toString('utf8');
}

function readExitCode(error: unknown): number | null {
  if (typeof error !== 'object' || error === null) {
    return null;
  }

  const record = error as { exitCode?: unknown };
  const code = record.exitCode;

  return typeof code === 'number' ? code : null;
}
