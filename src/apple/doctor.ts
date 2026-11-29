// Preflight checks. Everything automatable is checked; unavoidable UI steps are named.

import { stat } from 'node:fs/promises';
import { join } from 'node:path';

import { readAppleCredentials, readGoogleCredentials } from '../keychain.ts';
import { systemRunner } from '../process.ts';
import type { CommandRunner, LaunchConfig } from '../types.ts';
import { readJson, readObject, readText } from '../values.ts';
import { AppleClient } from './client.ts';

export type CheckStatus = 'ok' | 'warn' | 'fail';

export interface DoctorCheck {
  label: string;
  status: CheckStatus;
  detail: string;
}

export interface DoctorDependencies {
  runner?: CommandRunner;
  appleCredentials?: Awaited<ReturnType<typeof readAppleCredentials>>;
  googleServiceAccount?: (packageName: string) => Promise<string>;
}

export async function runDoctor(
  config: LaunchConfig,
  dependencies: DoctorDependencies = {},
): Promise<DoctorCheck[]> {
  const checks: DoctorCheck[] = [];
  const runner = dependencies.runner ?? systemRunner;
  const ios = config.ios;

  if (ios != null) {
    checks.push(await commandCheck('Xcode', 'xcodebuild', ['-version'], runner));
    checks.push(await pathCheck('iOS project', join(ios.projectPath, 'ios')));
    checks.push(await appleCredentialsCheck(dependencies.appleCredentials));
    checks.push(await appleAppCheck(ios.bundleId, dependencies.appleCredentials));
    checks.push({
      label: 'One-time Apple UI',
      status: 'warn',
      detail:
        'Create the API key in Users and Access → Integrations, create the App Store app record, and accept agreements/tax/banking.',
    });
  }

  const android = config.android;

  if (android != null) {
    checks.push(await commandCheck('Java', 'java', ['-version'], runner));
    checks.push(await pathCheck('Android project', join(android.projectPath, 'android')));
    checks.push(
      await googleCredentialsCheck(android.packageName, dependencies.googleServiceAccount),
    );
  }

  return checks;
}

async function commandCheck(
  label: string,
  command: string,
  args: readonly string[],
  runner: CommandRunner,
): Promise<DoctorCheck> {
  try {
    const result = await runner.run(command, args);
    // Version tools print to stdout or stderr; use the first non-empty line.
    let firstLine = result.stdout.split('\n')[0] ?? '';

    if (firstLine.length == 0) {
      firstLine = result.stderr.split('\n')[0] ?? '';
    }

    if (firstLine.length == 0) {
      firstLine = 'available';
    }

    return { label, status: 'ok', detail: firstLine.trim() };
  } catch (error) {
    return { label, status: 'fail', detail: readErrorMessage(error) };
  }
}

async function pathCheck(label: string, path: string): Promise<DoctorCheck> {
  try {
    const info = await stat(path);
    const status = info.isDirectory() ? 'ok' : 'fail';

    return { label, status, detail: path };
  } catch {
    return { label, status: 'fail', detail: `${path} does not exist.` };
  }
}

async function appleCredentialsCheck(
  supplied: Awaited<ReturnType<typeof readAppleCredentials>> | undefined,
): Promise<DoctorCheck> {
  try {
    const credentials = await pickAppleCredentials(supplied);

    return {
      label: 'Apple API key',
      status: 'ok',
      detail: `Key ${credentials.keyId} is available.`,
    };
  } catch (error) {
    return { label: 'Apple API key', status: 'fail', detail: readErrorMessage(error) };
  }
}

async function appleAppCheck(
  bundleId: string,
  supplied: Awaited<ReturnType<typeof readAppleCredentials>> | undefined,
): Promise<DoctorCheck> {
  try {
    const credentials = await pickAppleCredentials(supplied);
    const client = new AppleClient(credentials);

    await client.findApp(bundleId);

    return { label: 'App Store app', status: 'ok', detail: bundleId };
  } catch (error) {
    return { label: 'App Store app', status: 'fail', detail: readErrorMessage(error) };
  }
}

async function googleCredentialsCheck(
  packageName: string,
  supplied: ((packageName: string) => Promise<string>) | undefined,
): Promise<DoctorCheck> {
  try {
    const serviceAccount = await pickServiceAccount(packageName, supplied);
    const fields = readObject(
      readJson(serviceAccount, 'Play service account'),
      'Play service account',
    );
    const email = readText(fields, 'client_email');
    const detail = email ?? packageName;

    return {
      label: 'Play service account',
      status: 'ok',
      detail,
    };
  } catch (error) {
    return { label: 'Play service account', status: 'fail', detail: readErrorMessage(error) };
  }
}

async function pickAppleCredentials(
  supplied: Awaited<ReturnType<typeof readAppleCredentials>> | undefined,
): Promise<Awaited<ReturnType<typeof readAppleCredentials>>> {
  if (supplied != null) {
    return supplied;
  }

  return readAppleCredentials();
}

async function pickServiceAccount(
  packageName: string,
  supplied: ((packageName: string) => Promise<string>) | undefined,
): Promise<string> {
  if (supplied == null) {
    return readGoogleCredentials(packageName);
  }

  return supplied(packageName);
}

function readErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
