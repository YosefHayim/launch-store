// Preflight checks. Everything automatable is checked; unavoidable UI steps are named.

import { stat } from 'node:fs/promises';
import { join } from 'node:path';

import { readAppleCredentials, readGoogleCredentials } from './keychain.ts';
import { systemRunner } from './command-runner.ts';
import type { CommandRunner } from './command-runner.ts';
import type { LaunchConfig } from './launch-settings.ts';
import { readJson, readObject, readText } from './unknown-fields.ts';
import { AppleClient } from './apple/client.ts';

export type CheckStatus = 'ok' | 'warn' | 'fail';

export interface DoctorCheck {
  code: string;
  label: string;
  status: CheckStatus;
  detail: string;
  manual?: boolean;
  url?: string;
}

export interface DoctorDependencies {
  runner?: CommandRunner;
  appleCredentials?: Awaited<ReturnType<typeof readAppleCredentials>>;
  appleFetch?: typeof fetch;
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
    checks.push(await commandCheck('xcode', 'Xcode', 'xcodebuild', ['-version'], runner));
    checks.push(await pathCheck('ios.project', 'iOS project', join(ios.projectPath, 'ios')));
    checks.push(
      ...(await appleStoreChecks(
        ios.bundleId,
        dependencies.appleCredentials,
        dependencies.appleFetch,
      )),
    );
    checks.push({
      code: 'apple.manual',
      label: 'One-time Apple UI',
      status: 'warn',
      detail:
        'Create the API key in Users and Access → Integrations, create the App Store app record, and accept agreements/tax/banking.',
      manual: true,
      url: 'https://appstoreconnect.apple.com/access/integrations/api',
    });
  }

  const android = config.android;

  if (android != null) {
    checks.push(await commandCheck('java', 'Java', 'java', ['-version'], runner));
    checks.push(
      await pathCheck('android.project', 'Android project', join(android.projectPath, 'android')),
    );
    checks.push(
      await googleCredentialsCheck(android.packageName, dependencies.googleServiceAccount),
    );
  }

  return checks;
}

async function commandCheck(
  code: string,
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

    return { code, label, status: 'ok', detail: firstLine.trim() };
  } catch (error) {
    return { code, label, status: 'fail', detail: readErrorMessage(error) };
  }
}

async function pathCheck(code: string, label: string, path: string): Promise<DoctorCheck> {
  try {
    const info = await stat(path);
    const status = info.isDirectory() ? 'ok' : 'fail';

    return { code, label, status, detail: path };
  } catch {
    return { code, label, status: 'fail', detail: `${path} does not exist.` };
  }
}

async function appleStoreChecks(
  bundleId: string,
  supplied: Awaited<ReturnType<typeof readAppleCredentials>> | undefined,
  fetchImpl: typeof fetch | undefined,
): Promise<DoctorCheck[]> {
  try {
    const credentials = await pickAppleCredentials(supplied);
    const client = new AppleClient(credentials, fetchImpl == null ? {} : { fetchImpl });
    const app = await client.findApp(bundleId);
    const checks: DoctorCheck[] = [
      {
        code: 'apple.key',
        label: 'Apple API key',
        status: 'ok',
        detail: `Key ${credentials.keyId} is available.`,
      },
      { code: 'apple.app', label: 'App Store app', status: 'ok', detail: bundleId },
    ];
    const probes = roleProbes(app.id);
    const probeChecks = await Promise.all(
      probes.map(function probeRole(probe) {
        return roleProbe(client, probe);
      }),
    );

    checks.push(...probeChecks);

    return checks;
  } catch (error) {
    const detail = readErrorMessage(error);

    return [
      { code: 'apple.key', label: 'Apple API key', status: 'fail', detail },
      { code: 'apple.app', label: 'App Store app', status: 'fail', detail },
    ];
  }
}

interface RoleProbe {
  code: string;
  label: string;
  path: string;
}

function roleProbes(appId: string): RoleProbe[] {
  return [
    {
      code: 'apple.versions',
      label: 'ASC version access',
      path: `/apps/${appId}/appStoreVersions?limit=1`,
    },
    {
      code: 'apple.builds',
      label: 'ASC build access',
      path: `/builds?filter[app]=${appId}&limit=1`,
    },
    {
      code: 'apple.betaGroups',
      label: 'ASC beta group access',
      path: `/apps/${appId}/betaGroups?limit=1`,
    },
  ];
}

async function roleProbe(client: AppleClient, probe: RoleProbe): Promise<DoctorCheck> {
  try {
    await client.request('GET', probe.path);

    return { code: probe.code, label: probe.label, status: 'ok', detail: probe.path };
  } catch (error) {
    return {
      code: probe.code,
      label: probe.label,
      status: 'fail',
      detail: readErrorMessage(error),
    };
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
      code: 'google.serviceAccount',
      label: 'Play service account',
      status: 'ok',
      detail,
    };
  } catch (error) {
    return {
      code: 'google.serviceAccount',
      label: 'Play service account',
      status: 'fail',
      detail: readErrorMessage(error),
    };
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
