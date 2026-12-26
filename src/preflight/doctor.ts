// Preflight checks. Everything automatable is checked; unavoidable UI steps are named.

import { findApp } from '#src/apple/apps';
import { createAppleClient, type AppleClient } from '#src/apple/client';
import type { AppleCredentials } from '#src/apple/token';
import { childProcessRunner } from '#src/command-runner';
import type { CommandRunner } from '#src/command-runner';
import { createPlayClient, type PlayEditClient } from '#src/google-play/client';
import { loadAppleCredentials, loadGoogleCredentials } from '#src/store-credentials';
import { checkAppleReadiness, checkPlayReadiness } from '#src/preflight/store-readiness';
import { findNativeFolder, getExpoBinaryPath, type NativeFolder } from '#src/release/expo-prebuild';
import type { LaunchSettings, Platform } from '#src/settings/launch-settings';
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

  if (iosApp != null) {
    checks.push(
      await checkCommand({
        code: 'xcode',
        label: 'Xcode',
        command: 'xcodebuild',
        commandArguments: ['-version'],
        runner,
      }),
    );
    checks.push(
      await checkNativeFolder({
        code: 'ios.project',
        label: 'iOS project',
        appProjectPath: iosApp.projectPath,
        platform: 'ios',
      }),
    );
    checks.push(
      ...(await checkAppleStoreAccess({
        bundleId: iosApp.bundleId,
        plannedVersion: iosApp.version,
        suppliedCredentials: dependencies.appleCredentials,
        fetchImpl: dependencies.appleFetch,
      })),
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

  if (androidApp != null) {
    checks.push(
      await checkCommand({
        code: 'java',
        label: 'Java',
        command: 'java',
        commandArguments: ['-version'],
        runner,
      }),
    );
    checks.push(
      await checkNativeFolder({
        code: 'android.project',
        label: 'Android project',
        appProjectPath: androidApp.projectPath,
        platform: 'android',
      }),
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

interface CheckCommandOptions {
  code: string;
  label: string;
  command: string;
  commandArguments: readonly string[];
  runner: CommandRunner;
}

async function checkCommand({
  code,
  label,
  command,
  commandArguments,
  runner,
}: CheckCommandOptions): Promise<DoctorCheck> {
  try {
    const commandRun = await runner.run(command, commandArguments);
    // Version tools print to stdout or stderr; use the first line that has text.
    const printedLines = `${commandRun.stdout}\n${commandRun.stderr}`.split('\n');
    const firstPrintedLine = printedLines.find(function hasPrintedText(line) {
      return line.trim().length > 0;
    });

    if (firstPrintedLine == null) {
      return { code, label, status: 'ok', detail: 'available' };
    }

    return { code, label, status: 'ok', detail: firstPrintedLine.trim() };
  } catch (error) {
    return { code, label, status: 'fail', detail: pickErrorMessage(error) };
  }
}

interface CheckNativeFolderOptions {
  code: string;
  label: string;
  appProjectPath: string;
  platform: Platform;
}

/** Uses the same folder and Expo rules as launch upload, so both give one verdict. */
async function checkNativeFolder({
  code,
  label,
  appProjectPath,
  platform,
}: CheckNativeFolderOptions): Promise<DoctorCheck> {
  let nativeFolder: NativeFolder;

  try {
    nativeFolder = await findNativeFolder(appProjectPath, platform);
  } catch (error) {
    return { code, label, status: 'fail', detail: pickErrorMessage(error) };
  }

  const folderPath = nativeFolder.folderPath;

  switch (nativeFolder.folderStatus) {
    case 'present':
      return { code, label, status: 'ok', detail: folderPath };
    case 'not-a-folder':
      return { code, label, status: 'fail', detail: `${folderPath} is not a folder.` };
    case 'missing':
      break;
    default:
      throw new Error('Unknown native folder status.');
  }

  switch (nativeFolder.prebuildSupport) {
    case 'ready':
      return {
        code,
        label,
        status: 'warn',
        detail: `${folderPath} does not exist. launch upload offers to run Expo prebuild to create it.`,
      };
    case 'expo-not-installed':
      return {
        code,
        label,
        status: 'fail',
        detail: `${folderPath} does not exist, and Expo is not installed: ${getExpoBinaryPath(nativeFolder.appProjectPath)} not found. Install the project dependencies first. If your dependencies are hoisted, run npx expo prebuild --platform ${platform} in ${nativeFolder.appProjectPath} yourself.`,
      };
    case 'not-expo':
      return {
        code,
        label,
        status: 'fail',
        detail: `${folderPath} does not exist. Create the native project first.`,
      };
    default:
      throw new Error('Unknown Expo prebuild support.');
  }
}

interface CheckAppleStoreAccessOptions {
  bundleId: string;
  plannedVersion: string;
  suppliedCredentials: AppleCredentials | undefined;
  fetchImpl: typeof fetch | undefined;
}

async function checkAppleStoreAccess({
  bundleId,
  plannedVersion,
  suppliedCredentials,
  fetchImpl,
}: CheckAppleStoreAccessOptions): Promise<DoctorCheck[]> {
  try {
    const credentials = suppliedCredentials ?? (await loadAppleCredentials());
    const client = await createAppleClient(credentials, fetchImpl);
    const app = await findApp(client, bundleId);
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
