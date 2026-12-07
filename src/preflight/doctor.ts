// Preflight checks. Everything automatable is checked; unavoidable UI steps are named.

import { stat } from 'node:fs/promises';
import { join } from 'node:path';

import { createAppleClient, type AppleClient, type AppleCredentials } from '../apple/client.ts';
import { childProcessRunner } from '../command-runner.ts';
import type { CommandRunner } from '../command-runner.ts';
import { loadAppleCredentials, loadGoogleCredentials } from '../keychain.ts';
import type { LaunchSettings } from '../settings/launch-settings.ts';
import { pickErrorMessage, parseDocument, requireFields, pickString } from '../unknown-fields.ts';

export type DoctorCheckStatus = 'ok' | 'warn' | 'fail';

export interface DoctorCheck {
  code: string;
  label: string;
  status: DoctorCheckStatus;
  detail: string;
  manual?: boolean;
  url?: string;
}

export interface DoctorDependencies {
  runner?: CommandRunner;
  appleCredentials?: AppleCredentials;
  appleFetch?: typeof fetch;
  loadServiceAccountKey?: (packageName: string) => Promise<string>;
}

interface RoleProbe {
  code: string;
  label: string;
  path: string;
}

export async function runDoctor(
  settings: LaunchSettings,
  dependencies: DoctorDependencies = {},
): Promise<DoctorCheck[]> {
  const checks: DoctorCheck[] = [];
  const runner = dependencies.runner ?? childProcessRunner;
  const iosApp = settings.ios;
  const hasIosApp = iosApp != null;

  if (hasIosApp) {
    checks.push(await checkCommand('xcode', 'Xcode', 'xcodebuild', ['-version'], runner));
    checks.push(await checkFolder('ios.project', 'iOS project', join(iosApp.projectPath, 'ios')));
    checks.push(
      ...(await checkAppleStoreAccess(
        iosApp.bundleId,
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

  const androidApp = settings.android;
  const hasAndroidApp = androidApp != null;

  if (hasAndroidApp) {
    checks.push(await checkCommand('java', 'Java', 'java', ['-version'], runner));
    checks.push(
      await checkFolder(
        'android.project',
        'Android project',
        join(androidApp.projectPath, 'android'),
      ),
    );
    checks.push(
      await checkGoogleServiceAccount(androidApp.packageName, dependencies.loadServiceAccountKey),
    );
  }

  return checks;
}

async function checkCommand(
  code: string,
  label: string,
  command: string,
  commandArguments: readonly string[],
  runner: CommandRunner,
): Promise<DoctorCheck> {
  try {
    const commandRun = await runner.run(command, commandArguments);
    // Version tools print to stdout or stderr; use the first line that has text.
    const printedLines = `${commandRun.stdout}\n${commandRun.stderr}`.split('\n');
    const firstPrintedLine = printedLines.find(function hasPrintedText(line) {
      return line.trim().length > 0;
    });
    const hasNoPrintedLine = firstPrintedLine == null;

    if (hasNoPrintedLine) {
      return { code, label, status: 'ok', detail: 'available' };
    }

    return { code, label, status: 'ok', detail: firstPrintedLine.trim() };
  } catch (error) {
    return { code, label, status: 'fail', detail: pickErrorMessage(error) };
  }
}

async function checkFolder(code: string, label: string, path: string): Promise<DoctorCheck> {
  try {
    const pathStats = await stat(path);
    const isFolder = pathStats.isDirectory();

    if (isFolder) {
      return { code, label, status: 'ok', detail: path };
    }

    return { code, label, status: 'fail', detail: path };
  } catch {
    return { code, label, status: 'fail', detail: `${path} does not exist.` };
  }
}

async function checkAppleStoreAccess(
  bundleId: string,
  suppliedCredentials: AppleCredentials | undefined,
  fetchImpl: typeof fetch | undefined,
): Promise<DoctorCheck[]> {
  try {
    const credentials = suppliedCredentials ?? (await loadAppleCredentials());
    const client = await createAppleClient(credentials, fetchImpl);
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
    const probeChecks = await Promise.all(
      listRoleProbes(app.id).map(function probeRole(probe) {
        return checkRoleAccess(client, probe);
      }),
    );

    checks.push(...probeChecks);

    return checks;
  } catch (error) {
    const detail = pickErrorMessage(error);

    return [
      { code: 'apple.key', label: 'Apple API key', status: 'fail', detail },
      { code: 'apple.app', label: 'App Store app', status: 'fail', detail },
    ];
  }
}

function listRoleProbes(appId: string): RoleProbe[] {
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

async function checkRoleAccess(client: AppleClient, probe: RoleProbe): Promise<DoctorCheck> {
  try {
    await client.request('GET', probe.path);

    return { code: probe.code, label: probe.label, status: 'ok', detail: probe.path };
  } catch (error) {
    return {
      code: probe.code,
      label: probe.label,
      status: 'fail',
      detail: pickErrorMessage(error),
    };
  }
}

async function checkGoogleServiceAccount(
  packageName: string,
  loadServiceAccountKey: (packageName: string) => Promise<string> = loadGoogleCredentials,
): Promise<DoctorCheck> {
  try {
    const serviceAccountKey = await loadServiceAccountKey(packageName);
    const serviceAccountFields = requireFields(
      parseDocument(serviceAccountKey, 'Play service account'),
      'Play service account',
    );
    const clientEmail = pickString(serviceAccountFields, 'client_email');

    return {
      code: 'google.serviceAccount',
      label: 'Play service account',
      status: 'ok',
      detail: clientEmail ?? packageName,
    };
  } catch (error) {
    return {
      code: 'google.serviceAccount',
      label: 'Play service account',
      status: 'fail',
      detail: pickErrorMessage(error),
    };
  }
}
