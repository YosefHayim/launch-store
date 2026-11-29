// Preflight checks. Everything automatable is checked; unavoidable UI steps are named.

import { stat } from 'node:fs/promises';
import { join } from 'node:path';

import { AppleClient } from './client.ts';
import { readAppleCredentials, readGoogleCredentials } from '../keychain.ts';
import { systemRunner } from '../process.ts';
import type { CommandRunner, LaunchConfig } from '../types.ts';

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

  if (config.ios != null) {
    const ios = config.ios;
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

  if (config.android != null) {
    const android = config.android;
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
    const firstLine = result.stdout.split('\n')[0] ?? result.stderr.split('\n')[0] ?? 'available';

    return { label, status: 'ok', detail: firstLine.trim() };
  } catch (error) {
    return { label, status: 'fail', detail: readErrorMessage(error) };
  }
}

async function pathCheck(label: string, path: string): Promise<DoctorCheck> {
  try {
    const info = await stat(path);

    return {
      label,
      status: info.isDirectory() ? 'ok' : 'fail',
      detail: path,
    };
  } catch {
    return { label, status: 'fail', detail: `${path} does not exist.` };
  }
}

async function appleCredentialsCheck(
  supplied: Awaited<ReturnType<typeof readAppleCredentials>> | undefined,
): Promise<DoctorCheck> {
  try {
    const credentials = supplied ?? (await readAppleCredentials());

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
    const credentials = supplied ?? (await readAppleCredentials());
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
    const serviceAccount =
      supplied == null ? await readGoogleCredentials(packageName) : await supplied(packageName);
    const record = JSON.parse(serviceAccount) as Record<string, unknown>;
    const email = record['client_email'];

    return {
      label: 'Play service account',
      status: 'ok',
      detail: typeof email === 'string' ? email : packageName,
    };
  } catch (error) {
    return { label: 'Play service account', status: 'fail', detail: readErrorMessage(error) };
  }
}

function readErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
