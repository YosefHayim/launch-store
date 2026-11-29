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
    const isMacos = process.platform == 'darwin';

    if (!isMacos) {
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
        const isFailure = code != 0;

        if (isFailure) {
          const error = new Error(
            `${command} exited ${String(code)}. ${stderr.trim()}`,
          ) as Error & { exitCode: number | null };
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
  const value = await readGoogleValue(packageName, runner, env);
  const isMissing = value == null;

  if (isMissing) {
    throw new Error(
      `No Play service account for ${packageName}. Run launch init, or set LAUNCH_GOOGLE_SERVICE_ACCOUNT.`,
    );
  }

  const isEmpty = value.length == 0;

  if (isEmpty) {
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

  if (keyId == null) {
    return null;
  }

  if (keyId.length == 0) {
    return null;
  }

  if (issuerId == null) {
    return null;
  }

  if (issuerId.length == 0) {
    return null;
  }

  if (privateKey == null) {
    return null;
  }

  if (privateKey.length == 0) {
    return null;
  }

  return { keyId, issuerId, privateKey };
}

function readAppleFromJson(text: string): AppleCredentials {
  const fields = readJsonObject(text, 'Apple key');
  const keyId = readField(fields, 'keyId');
  const issuerId = readField(fields, 'issuerId');
  const privateKey = readField(fields, 'privateKey');

  return { keyId, issuerId, privateKey };
}

function readField(fields: Record<string, unknown>, name: string): string {
  const value = fields[name];
  const isMissing = typeof value != 'string';

  if (isMissing) {
    throw new Error(`The stored Apple key needs ${name}.`);
  }

  const isEmpty = value.length == 0;

  if (isEmpty) {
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

  if (typeof parsed != 'object') {
    throw new Error(`${label} must be a JSON object.`);
  }

  if (parsed == null) {
    throw new Error(`${label} must be a JSON object.`);
  }

  if (Array.isArray(parsed)) {
    throw new Error(`${label} must be a JSON object.`);
  }

  return parsed as Record<string, unknown>;
}

async function readGoogleValue(
  packageName: string,
  runner: SecretRunner,
  env: NodeJS.ProcessEnv,
): Promise<string | null> {
  const fromEnv = env['LAUNCH_GOOGLE_SERVICE_ACCOUNT'];

  if (fromEnv == null) {
    return readRawItem(runner, `google:${packageName}`);
  }

  if (fromEnv.length == 0) {
    return readRawItem(runner, `google:${packageName}`);
  }

  return fromEnv;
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
    const isMissing = exitCode == ITEM_NOT_FOUND;

    if (isMissing) {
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
  const hasTrailingNewline = stdout.endsWith('\n');
  const text = hasTrailingNewline ? stdout.slice(0, -1) : stdout;
  const isLegacyJson = text.startsWith('{');

  if (isLegacyJson) {
    return text;
  }

  return Buffer.from(text, 'base64').toString('utf8');
}

function readExitCode(error: unknown): number | null {
  if (typeof error != 'object') {
    return null;
  }

  if (error == null) {
    return null;
  }

  const fields = error as { exitCode?: unknown };
  const code = fields.exitCode;
  const hasCode = typeof code == 'number';

  if (!hasCode) {
    return null;
  }

  return code;
}
