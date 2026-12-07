// Preflight checks. Everything automatable is checked; unavoidable UI steps are named.

import { stat } from 'node:fs/promises';
import { join } from 'node:path';

import { createAppleClient, type AppleClient, type AppleCredentials } from '#src/apple/client';
import { childProcessRunner } from '#src/command-runner';
import type { CommandRunner } from '#src/command-runner';
import { createPlayClient, type PlayEditClient } from '#src/google-play/play-releases';
import { loadAppleCredentials, loadGoogleCredentials } from '#src/keychain';
import { checkAppleReadiness, checkPlayReadiness } from '#src/preflight/store-readiness';
import type { LaunchSettings } from '#src/settings/launch-settings';
import { pickErrorMessage, parseDocument, requireFields, pickString } from '#src/unknown-fields';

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
  createPlayEditClient?: (serviceAccountKey: string) => PlayEditClient;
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
        iosApp.version,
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
      ...(await checkGooglePlayAccess(
        androidApp.packageName,
        dependencies.loadServiceAccountKey ?? loadGoogleCredentials,
        dependencies.createPlayEditClient ?? createPlayClient,
      )),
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
    return {
      code,
      label,
      status: 'fail',
      detail: `${path} does not exist. Run npx expo prebuild to create it.`,
    };
  }
}

async function checkAppleStoreAccess(
  bundleId: string,
  plannedVersion: string,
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
    checks.push(...(await checkAppleReadiness(client, app.id, plannedVersion)));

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

async function checkGooglePlayAccess(
  packageName: string,
  loadServiceAccountKey: (packageName: string) => Promise<string>,
  createPlayEditClient: (serviceAccountKey: string) => PlayEditClient,
): Promise<DoctorCheck[]> {
  let serviceAccountCheck: DoctorCheck;
  let playClient: PlayEditClient;

  try {
    const serviceAccountKey = await loadServiceAccountKey(packageName);
    const serviceAccountFields = requireFields(
      parseDocument(serviceAccountKey, 'Play service account'),
      'Play service account',
    );
    const clientEmail = pickString(serviceAccountFields, 'client_email');

    playClient = createPlayEditClient(serviceAccountKey);
    serviceAccountCheck = {
      code: 'google.serviceAccount',
      label: 'Play service account',
      status: 'ok',
      detail: clientEmail ?? packageName,
    };
  } catch (error) {
    return [
      {
        code: 'google.serviceAccount',
        label: 'Play service account',
        status: 'fail',
        detail: pickErrorMessage(error),
      },
    ];
  }

  const readinessChecks = await checkPlayReadiness(playClient, packageName);

  return [serviceAccountCheck, ...readinessChecks];
}
