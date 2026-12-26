// Interactive setup: one config file and two keychain items.
// A first run asks every question. A re-run shows a menu and asks only about the parts the
// user picks, with the saved answers filled in.

import { stat, writeFile } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import type { AppleCredentials } from '#src/apple/token';
import { createAppleClient, listAllAppleResources } from '#src/apple/client';
import { pickAttribute } from '#src/apple/documents';
import { type KeychainRunner, macosKeychainRunner } from '#src/keychain';
import type { AndroidAppSettings } from '#src/settings/android-app';
import { createLaunchSettingsFileCode } from '#src/settings/settings-file';
import type { IosAppSettings } from '#src/settings/ios-app';
import { type LaunchSettings, loadLaunchSettings } from '#src/settings/launch-settings';
import { pickErrorMessage } from '#src/unknown-fields';
import type { CliUi } from '#src/cli/ui';
import {
  type ListAppleApps,
  type InitSession,
  loadExpoAppSettings,
  type ExpoAppSettings,
  type AppStoreApp,
} from '#src/cli/init/session';
import { askAppleKey, askPlayKey, findSavedAppleKey } from '#src/cli/init/store-keys';
import { askBundleId, safeName, askPackageName } from '#src/cli/init/app-ids';
import { askIosRelease, askAndroidRelease } from '#src/cli/init/release-questions';
import { askSettingsParts, type SettingsPart } from '#src/cli/init/settings-menu';

export interface InitCommandRequest {
  ui: CliUi;
  cwd?: string;
  settingsPath?: string | undefined;
  keychainRunner?: KeychainRunner;
  listAppleApps?: ListAppleApps;
}

export function parseInitArguments(commandArguments: string[]) {
  const { values: flags } = parseArgs({
    args: commandArguments,
    options: { config: { type: 'string' } },
  });

  return { settingsPath: flags.config };
}

export async function runInitCommand(initCommand: InitCommandRequest): Promise<LaunchSettings> {
  const ui = initCommand.ui;
  const cwd = initCommand.cwd ?? process.cwd();
  const settingsPath = resolve(cwd, initCommand.settingsPath ?? 'launch.config.ts');
  const settingsFileName = basename(settingsPath);
  const session: InitSession = {
    ui,
    cwd,
    settingsFileName,
    keychainRunner: initCommand.keychainRunner ?? macosKeychainRunner,
    listAppleApps: initCommand.listAppleApps ?? listAppStoreConnectApps,
  };

  await assertSettingsFolderPresent(settingsPath);

  ui.intro('launch init');

  const savedSettings = await loadSavedSettings(ui, settingsPath);

  if (savedSettings == null) {
    const settings = await createSettings(session);

    await writeFile(settingsPath, createLaunchSettingsFileCode(settings), 'utf8');

    ui.note('Run launch doctor to check your tools, keys, and store setup.', 'Next');
    ui.outro(`Wrote ${settingsPath}`);

    return settings;
  }

  const settings = await changeSavedSettings(session, savedSettings);
  const savedFileCode = createLaunchSettingsFileCode(savedSettings);
  const settingsFileCode = createLaunchSettingsFileCode(settings);

  if (settingsFileCode == savedFileCode) {
    ui.outro(`${settingsFileName} is unchanged.`);

    return settings;
  }

  await writeFile(settingsPath, settingsFileCode, 'utf8');

  ui.outro(`Updated ${settingsPath}`);

  return settings;
}

/** The saved settings, or null for a first run or when the user starts over. */
async function loadSavedSettings(ui: CliUi, settingsPath: string): Promise<LaunchSettings | null> {
  const hasSettingsFile = await isFilePresent(settingsPath);

  if (!hasSettingsFile) {
    return null;
  }

  try {
    return await loadLaunchSettings(settingsPath);
  } catch (error) {
    const settingsFileName = basename(settingsPath);

    ui.warn(`Could not load ${settingsFileName}: ${pickErrorMessage(error)}`);

    const isStartOverChosen = await ui.confirm(`Start over and replace ${settingsFileName}?`);

    if (!isStartOverChosen) {
      throw new Error('Cancelled.');
    }

    return null;
  }
}

async function createSettings(session: InitSession): Promise<LaunchSettings> {
  const ui = session.ui;
  const platformChoice = await ui.select('Which platforms does this app use?', [
    { value: 'ios', label: 'iOS' },
    { value: 'android', label: 'Android' },
    { value: 'both', label: 'iOS and Android', hint: 'recommended' },
  ]);
  const projectPath = await ui.askQuestion('Project root (the folder with app.json)', '.');
  const expoApp = await loadExpoAppSettings(resolve(session.cwd, projectPath));
  const name = await ui.askQuestion('Project name', expoApp.name ?? basename(session.cwd));
  const settings: LaunchSettings = { name, projectPath };

  if (['ios', 'both'].includes(platformChoice)) {
    settings.ios = await createIosApp(session, settings, expoApp);
  }

  if (['android', 'both'].includes(platformChoice)) {
    settings.android = await createAndroidApp(session, settings, expoApp);
  }

  return settings;
}

async function createIosApp(
  session: InitSession,
  settings: LaunchSettings,
  expoApp: ExpoAppSettings,
): Promise<IosAppSettings> {
  const appleCredentials = await askAppleKey(session, 'keepOrReplace');
  const bundleId = await askBundleId(session, {
    appName: settings.name,
    savedBundleId: null,
    expoApp,
    appleCredentials,
  });

  return askIosRelease(session.ui, {
    name: settings.name,
    bundleId,
    version: expoApp.version ?? '1.0.0',
    buildNumber: 1,
    scheme: safeName(settings.name),
    projectPath: settings.projectPath,
    releaseType: 'afterApproval',
  });
}

async function createAndroidApp(
  session: InitSession,
  settings: LaunchSettings,
  expoApp: ExpoAppSettings,
): Promise<AndroidAppSettings> {
  const packageName = await askPackageName(session.ui, {
    appName: settings.name,
    savedPackageName: null,
    expoApp,
    bundleId: settings.ios?.bundleId ?? null,
  });
  const androidApp = await askAndroidRelease(session.ui, {
    name: settings.name,
    packageName,
    version: expoApp.version ?? '1.0.0',
    versionCode: 1,
    track: 'production',
    projectPath: settings.projectPath,
  });

  await askPlayKey(session, packageName, 'keepOrReplace');

  return androidApp;
}

async function changeSavedSettings(
  session: InitSession,
  savedSettings: LaunchSettings,
): Promise<LaunchSettings> {
  const ui = session.ui;
  const pickedParts = await askSettingsParts(session, savedSettings);

  if (pickedParts.length == 0) {
    return savedSettings;
  }

  const settings: LaunchSettings = { ...savedSettings };

  if (pickedParts.includes('project')) {
    settings.projectPath = await ui.askQuestion(
      'Project root (the folder with app.json)',
      savedSettings.projectPath,
    );
    settings.name = await ui.askQuestion('Project name', savedSettings.name);
  }

  const expoApp = await loadExpoAppSettings(resolve(session.cwd, settings.projectPath));
  const savedIosApp = savedSettings.ios;

  if (savedIosApp != null) {
    settings.ios = await changeIosApp(session, {
      iosApp: followProject(savedIosApp, savedSettings, settings),
      pickedParts,
      expoApp,
    });
  }

  if (pickedParts.includes('addIos')) {
    settings.ios = await createIosApp(session, settings, expoApp);
  }

  const savedAndroidApp = savedSettings.android;

  if (savedAndroidApp != null) {
    settings.android = await changeAndroidApp(session, {
      androidApp: followProject(savedAndroidApp, savedSettings, settings),
      pickedParts,
      expoApp,
      bundleId: settings.ios?.bundleId ?? null,
    });
  }

  if (pickedParts.includes('addAndroid')) {
    settings.android = await createAndroidApp(session, settings, expoApp);
  }

  return settings;
}

/** The project name and root an app shares with the project, moved along when the project's change. */
interface ProjectAnswers {
  name: string;
  projectPath: string;
}

function followProject<AppSettings extends ProjectAnswers>(
  appSettings: AppSettings,
  savedProject: ProjectAnswers,
  project: ProjectAnswers,
): AppSettings {
  const followedApp = { ...appSettings };

  if (appSettings.name == savedProject.name) {
    followedApp.name = project.name;
  }

  if (appSettings.projectPath == savedProject.projectPath) {
    followedApp.projectPath = project.projectPath;
  }

  return followedApp;
}

interface IosAppChange {
  iosApp: IosAppSettings;
  pickedParts: SettingsPart[];
  expoApp: ExpoAppSettings;
}

async function changeIosApp(session: InitSession, change: IosAppChange): Promise<IosAppSettings> {
  let iosApp = change.iosApp;
  let appleCredentials: AppleCredentials | null = null;

  if (change.pickedParts.includes('appleKey')) {
    appleCredentials = await askAppleKey(session, 'replace');
  }

  if (change.pickedParts.includes('iosApp')) {
    if (appleCredentials == null) {
      appleCredentials = await findSavedAppleKey(session);
    }

    const bundleId = await askBundleId(session, {
      appName: iosApp.name,
      savedBundleId: iosApp.bundleId,
      expoApp: change.expoApp,
      appleCredentials,
    });

    iosApp = { ...iosApp, bundleId };
  }

  if (change.pickedParts.includes('iosRelease')) {
    iosApp = await askIosRelease(session.ui, iosApp);
  }

  return iosApp;
}

interface AndroidAppChange {
  androidApp: AndroidAppSettings;
  pickedParts: SettingsPart[];
  expoApp: ExpoAppSettings;
  bundleId: string | null;
}

async function changeAndroidApp(
  session: InitSession,
  change: AndroidAppChange,
): Promise<AndroidAppSettings> {
  let androidApp = change.androidApp;
  const savedPackageName = androidApp.packageName;

  if (change.pickedParts.includes('androidApp')) {
    const packageName = await askPackageName(session.ui, {
      appName: androidApp.name,
      savedPackageName,
      expoApp: change.expoApp,
      bundleId: change.bundleId,
    });

    androidApp = { ...androidApp, packageName };
  }

  if (change.pickedParts.includes('androidRelease')) {
    androidApp = await askAndroidRelease(session.ui, androidApp);
  }

  if (change.pickedParts.includes('playKey')) {
    await askPlayKey(session, androidApp.packageName, 'replace');

    return androidApp;
  }

  // The Play key is saved per package name, so a new package needs its key too.
  if (androidApp.packageName != savedPackageName) {
    await askPlayKey(session, androidApp.packageName, 'keepOrReplace');
  }

  return androidApp;
}

// @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps
async function listAppStoreConnectApps(credentials: AppleCredentials): Promise<AppStoreApp[]> {
  const client = await createAppleClient(credentials);
  const appResources = await listAllAppleResources(
    client,
    '/apps?limit=200&fields[apps]=name,bundleId',
  );
  const appStoreApps: AppStoreApp[] = [];

  for (const appResource of appResources) {
    const name = pickAttribute(appResource, 'name');
    const bundleId = pickAttribute(appResource, 'bundleId');
    const hasAppIds = name != null && bundleId != null;

    if (hasAppIds) {
      appStoreApps.push({ name, bundleId });
    }
  }

  return appStoreApps;
}

/** Stops before any question when the folder for the settings file is missing or is a file. */
async function assertSettingsFolderPresent(settingsPath: string): Promise<void> {
  const settingsFolder = dirname(settingsPath);
  let folderStats: Awaited<ReturnType<typeof stat>> | null = null;

  try {
    folderStats = await stat(settingsFolder);
  } catch {
    folderStats = null;
  }

  if (folderStats == null) {
    throw new Error(`The folder for ${basename(settingsPath)} does not exist: ${settingsFolder}`);
  }

  if (!folderStats.isDirectory()) {
    throw new Error(`The folder for ${basename(settingsPath)} is not a folder: ${settingsFolder}`);
  }
}

async function isFilePresent(filePath: string): Promise<boolean> {
  try {
    await stat(filePath);

    return true;
  } catch {
    return false;
  }
}
