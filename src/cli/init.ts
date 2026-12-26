// Interactive setup: one config file and two keychain items.
// A first run asks every question. A re-run shows a menu and asks only about the parts the
// user picks, with the saved answers filled in.

import { constants } from 'node:fs';
import { open, stat, writeFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { buffer } from 'node:stream/consumers';
import { parseArgs } from 'node:util';

import {
  type AppleCredentials,
  createAppleClient,
  listAllAppleResources,
  pickAttribute,
} from '#src/apple/client';
import {
  getKeychainSecret,
  KEYCHAIN_SERVICE,
  type KeychainRunner,
  macosKeychainRunner,
  parseAppleCredentials,
  saveAppleCredentials,
  saveGoogleCredentials,
} from '#src/keychain';
import { loadExpoAppFields } from '#src/migrate/migrated-setup';
import {
  type AndroidAppSettings,
  type AppReleaseType,
  createLaunchSettingsFileCode,
  type IosAppSettings,
  type LaunchSettings,
  loadLaunchSettings,
} from '#src/settings/launch-settings';
import {
  parseDocument,
  pickErrorMessage,
  pickFields,
  pickOptionalString,
  pickString,
} from '#src/unknown-fields';
import type { CliUi, PromptOption } from '#src/cli/ui';

export interface InitCommandRequest {
  ui: CliUi;
  cwd?: string;
  settingsPath?: string | undefined;
  keychainRunner?: KeychainRunner;
  listAppleApps?: ListAppleApps;
}

/** An app that already exists in App Store Connect. */
export interface AppStoreApp {
  name: string;
  bundleId: string;
}

export type ListAppleApps = (credentials: AppleCredentials) => Promise<AppStoreApp[]>;

/** What every init step needs: the terminal, the keychain, and the App Store app list. */
interface InitSession {
  ui: CliUi;
  cwd: string;
  settingsFileName: string;
  keychainRunner: KeychainRunner;
  listAppleApps: ListAppleApps;
}

/** The IDs and version the project's app.json already holds, each null when it is not there. */
interface ExpoAppSettings {
  name: string | null;
  version: string | null;
  bundleId: string | null;
  packageName: string | null;
}

/** keepOrReplace offers to keep a saved key; replace always asks for a new key file. */
type KeyChoice = 'keepOrReplace' | 'replace';

type SettingsPart =
  | 'project'
  | 'iosApp'
  | 'iosRelease'
  | 'appleKey'
  | 'addIos'
  | 'androidApp'
  | 'androidRelease'
  | 'playKey'
  | 'addAndroid';

/** The most a key file may hold. A .p8 key is under 1 KB and a service account key under 3 KB. */
const KEY_FILE_SIZE_LIMIT = 64 * 1024;

/** A select value no bundle ID can have, since bundle IDs never hold a space. */
const NEW_BUNDLE_ID_CHOICE = 'new bundle ID';

const RELEASE_CHOICES: PromptOption[] = [
  { value: 'afterApproval', label: 'Yes', hint: 'recommended' },
  { value: 'manual', label: 'No, release manually' },
];

export function parseInitArguments(commandArguments: string[]) {
  const { values: flags } = parseArgs({
    args: commandArguments,
    options: { config: { type: 'string' } },
  });

  return { settingsPath: flags.config };
}

export async function runInitCommand(request: InitCommandRequest): Promise<LaunchSettings> {
  const ui = request.ui;
  const cwd = request.cwd ?? process.cwd();
  const settingsPath = resolve(cwd, request.settingsPath ?? 'launch.config.ts');
  const settingsFileName = basename(settingsPath);
  const session: InitSession = {
    ui,
    cwd,
    settingsFileName,
    keychainRunner: request.keychainRunner ?? macosKeychainRunner,
    listAppleApps: request.listAppleApps ?? listAppStoreConnectApps,
  };

  ui.intro('launch init');

  const savedSettings = await loadSavedSettings(ui, settingsPath);
  const hasSavedSettings = savedSettings != null;

  if (!hasSavedSettings) {
    const settings = await createSettings(session);

    await writeFile(settingsPath, createLaunchSettingsFileCode(settings), 'utf8');

    ui.note('Run launch doctor to check your tools, keys, and store setup.', 'Next');
    ui.outro(`Wrote ${settingsPath}`);

    return settings;
  }

  const settings = await changeSavedSettings(session, savedSettings);
  const savedFileCode = createLaunchSettingsFileCode(savedSettings);
  const settingsFileCode = createLaunchSettingsFileCode(settings);
  const isSettingsFileChanged = settingsFileCode != savedFileCode;

  if (!isSettingsFileChanged) {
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

  const wantsIos = ['ios', 'both'].includes(platformChoice);

  if (wantsIos) {
    settings.ios = await createIosApp(session, settings, expoApp);
  }

  const wantsAndroid = ['android', 'both'].includes(platformChoice);

  if (wantsAndroid) {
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
  const isNothingPicked = pickedParts.length == 0;

  if (isNothingPicked) {
    return savedSettings;
  }

  const settings: LaunchSettings = { ...savedSettings };
  const isProjectPicked = pickedParts.includes('project');

  if (isProjectPicked) {
    settings.projectPath = await ui.askQuestion(
      'Project root (the folder with app.json)',
      savedSettings.projectPath,
    );
    settings.name = await ui.askQuestion('Project name', savedSettings.name);
  }

  const expoApp = await loadExpoAppSettings(resolve(session.cwd, settings.projectPath));
  const savedIosApp = savedSettings.ios;
  const hasSavedIosApp = savedIosApp != null;

  if (hasSavedIosApp) {
    settings.ios = await changeIosApp(session, {
      iosApp: followProject(savedIosApp, savedSettings, settings),
      pickedParts,
      expoApp,
    });
  }

  const isIosAdded = pickedParts.includes('addIos');

  if (isIosAdded) {
    settings.ios = await createIosApp(session, settings, expoApp);
  }

  const savedAndroidApp = savedSettings.android;
  const hasSavedAndroidApp = savedAndroidApp != null;

  if (hasSavedAndroidApp) {
    settings.android = await changeAndroidApp(session, {
      androidApp: followProject(savedAndroidApp, savedSettings, settings),
      pickedParts,
      expoApp,
      bundleId: settings.ios?.bundleId ?? null,
    });
  }

  const isAndroidAdded = pickedParts.includes('addAndroid');

  if (isAndroidAdded) {
    settings.android = await createAndroidApp(session, settings, expoApp);
  }

  return settings;
}

async function askSettingsParts(
  session: InitSession,
  savedSettings: LaunchSettings,
): Promise<SettingsPart[]> {
  const choices: PromptOption[] = [
    {
      value: 'project',
      label: 'Project name and root',
      hint: `now ${savedSettings.name} in ${savedSettings.projectPath}`,
    },
  ];
  const iosApp = savedSettings.ios;
  const hasIosApp = iosApp != null;

  if (hasIosApp) {
    choices.push(
      { value: 'iosApp', label: 'iOS bundle ID', hint: `now ${iosApp.bundleId}` },
      {
        value: 'iosRelease',
        label: 'iOS version, build number, scheme, and release',
        hint: `now ${iosApp.version} (${iosApp.buildNumber})`,
      },
      { value: 'appleKey', label: 'Apple API key (.p8 file)' },
    );
  } else {
    choices.push({ value: 'addIos', label: 'Add the iOS app' });
  }

  const androidApp = savedSettings.android;
  const hasAndroidApp = androidApp != null;

  if (hasAndroidApp) {
    choices.push(
      { value: 'androidApp', label: 'Android package name', hint: `now ${androidApp.packageName}` },
      {
        value: 'androidRelease',
        label: 'Android version, version code, track, notes, and rollout',
        hint: `now ${androidApp.version} (${androidApp.versionCode}) on ${androidApp.track}`,
      },
      { value: 'playKey', label: 'Play service account (.json file)' },
    );
  } else {
    choices.push({ value: 'addAndroid', label: 'Add the Android app' });
  }

  const pickedPartNames = await session.ui.chooseMany(
    `${session.settingsFileName} exists. What do you want to change? (Space picks, Enter goes on)`,
    choices,
  );

  return pickedPartNames.map(parseSettingsPart);
}

function parseSettingsPart(pickedValue: string): SettingsPart {
  switch (pickedValue) {
    case 'project':
    case 'iosApp':
    case 'iosRelease':
    case 'appleKey':
    case 'addIos':
    case 'androidApp':
    case 'androidRelease':
    case 'playKey':
    case 'addAndroid':
      return pickedValue;
    default:
      throw new Error(`Unknown choice ${pickedValue}.`);
  }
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
  const isAppNameShared = appSettings.name == savedProject.name;

  if (isAppNameShared) {
    followedApp.name = project.name;
  }

  const isAppPathShared = appSettings.projectPath == savedProject.projectPath;

  if (isAppPathShared) {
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
  const isAppleKeyPicked = change.pickedParts.includes('appleKey');

  if (isAppleKeyPicked) {
    appleCredentials = await askAppleKey(session, 'replace');
  }

  const isIosAppPicked = change.pickedParts.includes('iosApp');

  if (isIosAppPicked) {
    const hasAppleCredentials = appleCredentials != null;

    if (!hasAppleCredentials) {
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

  const isIosReleasePicked = change.pickedParts.includes('iosRelease');

  if (isIosReleasePicked) {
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
  const isAndroidAppPicked = change.pickedParts.includes('androidApp');

  if (isAndroidAppPicked) {
    const packageName = await askPackageName(session.ui, {
      appName: androidApp.name,
      savedPackageName,
      expoApp: change.expoApp,
      bundleId: change.bundleId,
    });

    androidApp = { ...androidApp, packageName };
  }

  const isAndroidReleasePicked = change.pickedParts.includes('androidRelease');

  if (isAndroidReleasePicked) {
    androidApp = await askAndroidRelease(session.ui, androidApp);
  }

  const isPlayKeyPicked = change.pickedParts.includes('playKey');

  if (isPlayKeyPicked) {
    await askPlayKey(session, androidApp.packageName, 'replace');

    return androidApp;
  }

  // The Play key is saved per package name, so a new package needs its key too.
  const isPackageNameChanged = androidApp.packageName != savedPackageName;

  if (isPackageNameChanged) {
    await askPlayKey(session, androidApp.packageName, 'keepOrReplace');
  }

  return androidApp;
}

async function loadExpoAppSettings(projectFolder: string): Promise<ExpoAppSettings> {
  const expoFields = await loadExpoAppFields(projectFolder);
  const hasNoExpoFields = expoFields == null;

  if (hasNoExpoFields) {
    return { name: null, version: null, bundleId: null, packageName: null };
  }

  return {
    name: pickString(expoFields, 'name'),
    version: pickString(expoFields, 'version'),
    bundleId: pickOptionalString(pickFields(expoFields['ios']), 'bundleIdentifier'),
    packageName: pickOptionalString(pickFields(expoFields['android']), 'package'),
  };
}

// @see https://developer.apple.com/documentation/appstoreconnectapi/creating-api-keys-for-app-store-connect-api
async function askAppleKey(session: InitSession, keyChoice: KeyChoice): Promise<AppleCredentials> {
  const ui = session.ui;
  const savedKey = await findSavedAppleKey(session);
  const canKeepSavedKey = savedKey != null && keyChoice == 'keepOrReplace';

  if (canKeepSavedKey) {
    const isSavedKeyKept = await ui.confirm(`Keep the saved Apple key (Key ID ${savedKey.keyId})?`);

    if (isSavedKeyKept) {
      return savedKey;
    }
  }

  ui.step(
    'Apple API key: App Store Connect → Users and Access → Integrations → Team Keys. Apple lets you download the .p8 file once.',
  );

  const keyPath = await ui.askFilePath(
    'Path to the App Store Connect API key (.p8 file, Tab completes)',
    async function findApiKeyFileProblem(filePath) {
      return findKeyFileProblem(filePath, findApiKeyProblem);
    },
  );
  const privateKey = await loadCheckedKeyFile(keyPath, findApiKeyProblem);
  const keyId = await ui.askQuestion(
    'Key ID (shown next to the key in App Store Connect)',
    pickKeyIdFromFileName(keyPath) ?? savedKey?.keyId ?? null,
  );
  const issuerId = await ui.askQuestion(
    'Issuer ID (shown above the list of keys)',
    savedKey?.issuerId ?? null,
  );
  const credentials: AppleCredentials = { keyId, issuerId, privateKey };

  await saveAppleCredentials(credentials, session.keychainRunner);

  ui.step(
    `Saved the Apple key in the macOS keychain.\nCheck it: security find-generic-password -s ${KEYCHAIN_SERVICE} -a apple`,
  );

  return credentials;
}

/** The Apple key saved in the keychain, or null when none is saved or it is not usable. */
async function findSavedAppleKey(session: InitSession): Promise<AppleCredentials | null> {
  const savedKey = await getKeychainSecret(session.keychainRunner, 'apple');
  const hasSavedKey = savedKey != null;

  if (!hasSavedKey) {
    return null;
  }

  try {
    const credentials = parseAppleCredentials(savedKey);
    const hasPrivateKeyFile = isPrivateKeyFile(credentials.privateKey);

    if (!hasPrivateKeyFile) {
      session.ui.warn('The saved Apple key has no .p8 private key in it. Pick the .p8 file again.');

      return null;
    }

    return credentials;
  } catch (error) {
    session.ui.warn(`The saved Apple key is not usable: ${pickErrorMessage(error)}`);

    return null;
  }
}

function findApiKeyProblem(keyFile: string): string | null {
  const isApiKeyFile = isPrivateKeyFile(keyFile);

  if (!isApiKeyFile) {
    return 'That file is not a .p8 private key. It starts with -----BEGIN PRIVATE KEY-----.';
  }

  return null;
}

/** True for the text of a .p8 file, which starts with the PEM private key line, not a key inside JSON. */
function isPrivateKeyFile(keyFile: string): boolean {
  return keyFile.trimStart().startsWith('-----BEGIN PRIVATE KEY-----');
}

/** The Key ID in a file name Apple gave the key, such as BJ7439W2N6 in AuthKey_BJ7439W2N6.p8. */
function pickKeyIdFromFileName(keyPath: string): string | null {
  // AuthKey_, then the Key ID in capital letters and digits, then .p8
  const appleKeyFileName = /^AuthKey_([A-Z0-9]+)\.p8$/;

  return appleKeyFileName.exec(basename(keyPath))?.[1] ?? null;
}

interface BundleIdQuestion {
  appName: string;
  savedBundleId: string | null;
  expoApp: ExpoAppSettings;
  appleCredentials: AppleCredentials | null;
}

// @see https://developer.apple.com/documentation/bundleresources/information-property-list/cfbundleidentifier
async function askBundleId(session: InitSession, question: BundleIdQuestion): Promise<string> {
  const ui = session.ui;
  const knownBundleId = question.savedBundleId ?? question.expoApp.bundleId;
  const appStoreApps = await findAppStoreApps(session, question.appleCredentials);
  const listedBundleId = await askAppStoreApp(ui, appStoreApps, knownBundleId);
  const isListedAppPicked = listedBundleId != null;

  if (isListedAppPicked) {
    warnWhenAppFileDiffers(ui, 'ios.bundleIdentifier', question.expoApp.bundleId, listedBundleId);

    return listedBundleId;
  }

  const newBundleId = await askNewBundleId(ui, question.appName, knownBundleId);

  warnWhenAppFileDiffers(ui, 'ios.bundleIdentifier', question.expoApp.bundleId, newBundleId);

  return newBundleId;
}

/** The bundle ID of the App Store app the user picks, or null when none is listed or they want a new one. */
async function askAppStoreApp(
  ui: CliUi,
  appStoreApps: AppStoreApp[],
  knownBundleId: string | null,
): Promise<string | null> {
  const hasNoAppStoreApps = appStoreApps.length == 0;

  if (hasNoAppStoreApps) {
    return null;
  }

  const choices = appStoreApps.map(function createAppStoreAppChoice(appStoreApp): PromptOption {
    return { value: appStoreApp.bundleId, label: appStoreApp.name, hint: appStoreApp.bundleId };
  });

  choices.push({ value: NEW_BUNDLE_ID_CHOICE, label: 'A new app', hint: 'type a new bundle ID' });

  let chosenBundleId: string | null = null;
  const isKnownAppListed = appStoreApps.some(function isKnownApp(appStoreApp) {
    return appStoreApp.bundleId == knownBundleId;
  });

  if (isKnownAppListed) {
    chosenBundleId = knownBundleId;
  }

  const pickedBundleId = await ui.select(
    'Which App Store Connect app is this?',
    choices,
    chosenBundleId,
  );
  const isNewAppPicked = pickedBundleId == NEW_BUNDLE_ID_CHOICE;

  if (isNewAppPicked) {
    return null;
  }

  return pickedBundleId;
}

async function askNewBundleId(
  ui: CliUi,
  appName: string,
  knownBundleId: string | null,
): Promise<string> {
  let suggestedBundleId = knownBundleId;
  const hasSuggestedBundleId = suggestedBundleId != null;

  if (!hasSuggestedBundleId) {
    suggestedBundleId = await askIdSuggestionFromDomain(ui, appName);
  }

  ui.warn(
    'The bundle ID is permanent: after the first upload, App Store Connect never lets you change it.',
  );

  return ui.askQuestion(
    'iOS bundle ID (like com.acme.demo)',
    suggestedBundleId,
    findBundleIdProblem,
  );
}

/** The apps in App Store Connect, or none when there is no key or the list fails. */
async function findAppStoreApps(
  session: InitSession,
  appleCredentials: AppleCredentials | null,
): Promise<AppStoreApp[]> {
  const hasAppleCredentials = appleCredentials != null;

  if (!hasAppleCredentials) {
    return [];
  }

  try {
    return await session.ui.waitFor('Loading your App Store Connect apps', function listApps() {
      return session.listAppleApps(appleCredentials);
    });
  } catch (error) {
    session.ui.warn(
      `Could not list your App Store Connect apps: ${pickErrorMessage(error)} Type the bundle ID instead.`,
    );

    return [];
  }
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

function findBundleIdProblem(bundleId: string): string | null {
  // Two or more parts split by dots, each of letters, digits, and hyphens, such as com.acme.demo
  const bundleIdShape = /^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;
  const isBundleIdShape = bundleIdShape.test(bundleId);

  if (!isBundleIdShape) {
    return 'Use letters, digits, and hyphens, in two or more parts split by dots, such as com.acme.demo.';
  }

  return null;
}

interface PackageNameQuestion {
  appName: string;
  savedPackageName: string | null;
  expoApp: ExpoAppSettings;
  bundleId: string | null;
}

// @see https://developer.android.com/build/configure-app-module#set-namespace
async function askPackageName(ui: CliUi, question: PackageNameQuestion): Promise<string> {
  let suggestedPackageName = question.savedPackageName ?? question.expoApp.packageName;
  const bundleId = question.bundleId;
  const canSuggestFromBundleId = suggestedPackageName == null && bundleId != null;

  if (canSuggestFromBundleId) {
    suggestedPackageName = createPackageNameSuggestion(bundleId);
  }

  const hasSuggestedPackageName = suggestedPackageName != null;

  if (!hasSuggestedPackageName) {
    suggestedPackageName = await askIdSuggestionFromDomain(ui, question.appName);
  }

  ui.warn(
    'The package name is permanent: after the first upload, Google Play never lets you change it.',
  );

  const packageName = await ui.askQuestion(
    'Android package name (like com.acme.demo)',
    suggestedPackageName,
    findPackageNameProblem,
  );

  warnWhenAppFileDiffers(ui, 'android.package', question.expoApp.packageName, packageName);

  return packageName;
}

/** The bundle ID as a package name, or null when too little of it is left to use. */
export function createPackageNameSuggestion(bundleId: string): string | null {
  const packageParts = bundleId.split('.').map(function pickPackagePart(bundlePart) {
    // Any character a package name part may not hold
    const unusableCharacters = /[^a-zA-Z0-9_]/g;
    // The digits and underscores at the start, since each part starts with a letter
    const leadingNonLetters = /^[0-9_]+/;

    return bundlePart.replace(unusableCharacters, '').replace(leadingNonLetters, '');
  });
  const usableParts = packageParts.filter(function isUsablePart(packagePart) {
    return packagePart.length > 0;
  });
  const hasEnoughParts = usableParts.length >= 2;

  if (!hasEnoughParts) {
    return null;
  }

  return usableParts.join('.');
}

function findPackageNameProblem(packageName: string): string | null {
  // Two or more parts split by dots, each starting with a letter, then letters, digits, or underscores
  const packageNameShape = /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/;
  const isPackageNameShape = packageNameShape.test(packageName);

  if (!isPackageNameShape) {
    return 'Use two or more parts split by dots. Each part starts with a letter and holds only letters, digits, and underscores, such as com.acme.demo.';
  }

  return null;
}

async function askIdSuggestionFromDomain(ui: CliUi, appName: string): Promise<string> {
  const exampleAppId = createAppIdSuggestion('acme.com', appName);
  const domain = await ui.askQuestion(
    `Your domain, to suggest the app ID (acme.com gives ${exampleAppId})`,
    null,
    findDomainProblem,
  );

  return createAppIdSuggestion(domain, appName);
}

function findDomainProblem(domain: string): string | null {
  try {
    createAppIdSuggestion(domain, 'app');

    return null;
  } catch (error) {
    return pickErrorMessage(error);
  }
}

function warnWhenAppFileDiffers(
  ui: CliUi,
  fieldName: string,
  appFileId: string | null,
  chosenId: string,
): void {
  const isAppFileDifferent = appFileId != null && appFileId != chosenId;

  if (isAppFileDifferent) {
    ui.warn(
      `app.json has ${fieldName} ${appFileId}. Change it to ${chosenId}, then run npx expo prebuild --clean.`,
    );
  }
}

/**
 * The reversed domain and then the app name, such as com.acme.demo for acme.com and Demo.
 * Each part is lower-case letters and digits and starts with a letter, so both stores accept it.
 */
export function createAppIdSuggestion(domain: string, appName: string): string {
  const domainParts = listDomainIdParts(domain);
  const hasDomainParts = domainParts.length > 0;

  if (!hasDomainParts) {
    throw new Error(
      `${domain} has no letters to use in an app ID. Enter a domain such as acme.com.`,
    );
  }

  const appNamePart = pickIdPart(appName);
  const hasAppNamePart = appNamePart.length > 0;

  if (!hasAppNamePart) {
    return [...domainParts.reverse(), 'app'].join('.');
  }

  return [...domainParts.reverse(), appNamePart].join('.');
}

function listDomainIdParts(domain: string): string[] {
  // A leading web address scheme, such as https://
  const schemeStart = /^[a-z]+:\/\//;
  const hostName = domain.trim().toLowerCase().replace(schemeStart, '').split('/')[0] ?? '';
  const hostParts = hostName.split('.');
  const isWebPrefix = hostParts[0] == 'www';

  if (isWebPrefix) {
    hostParts.shift();
  }

  const idParts = hostParts.map(pickIdPart);

  return idParts.filter(function isUsablePart(idPart) {
    return idPart.length > 0;
  });
}

/** The word in lower-case letters and digits, starting with a letter. */
function pickIdPart(word: string): string {
  // The digits at the start, which no ID part may begin with.
  const leadingDigits = /^[0-9]+/;

  return safeName(word).replace(leadingDigits, '');
}

async function askIosRelease(ui: CliUi, iosApp: IosAppSettings): Promise<IosAppSettings> {
  const version = await ui.askQuestion('iOS version (like 1.0.0)', iosApp.version);
  const buildNumber = await ui.askQuestion(
    'iOS build number',
    String(iosApp.buildNumber),
    findWholeNumberProblem,
  );
  const scheme = await ui.askQuestion('Xcode scheme', iosApp.scheme);
  const releaseChoice = await ui.select(
    'Release after App Store approval?',
    RELEASE_CHOICES,
    iosApp.releaseType ?? 'afterApproval',
  );

  return {
    ...iosApp,
    version,
    buildNumber: Number(buildNumber),
    scheme,
    releaseType: parseReleaseTypeChoice(releaseChoice),
  };
}

async function askAndroidRelease(
  ui: CliUi,
  androidApp: AndroidAppSettings,
): Promise<AndroidAppSettings> {
  const version = await ui.askQuestion('Android version name (like 1.0.0)', androidApp.version);
  const versionCode = await ui.askQuestion(
    'Android version code',
    String(androidApp.versionCode),
    findWholeNumberProblem,
  );
  const track = await ui.askQuestion(
    'Play track (production, beta, alpha, or internal)',
    androidApp.track,
  );
  const releaseNotes: Record<string, string> = { ...androidApp.releaseNotes };
  const notes = await ui.askOptionalQuestion(
    'Release notes for en-US (optional, Enter skips)',
    releaseNotes['en-US'] ?? null,
  );
  let savedRolloutFraction: string | null = null;
  const hasSavedRolloutFraction = androidApp.rolloutFraction != null;

  if (hasSavedRolloutFraction) {
    savedRolloutFraction = String(androidApp.rolloutFraction);
  }

  const rolloutFraction = await ui.askOptionalQuestion(
    'Staged rollout fraction, between 0 and 1 (optional, Enter releases to everyone)',
    savedRolloutFraction,
    findFractionProblem,
  );
  const changedApp: AndroidAppSettings = {
    ...androidApp,
    version,
    versionCode: Number(versionCode),
    track,
  };

  const hasNotes = notes != null;

  if (hasNotes) {
    releaseNotes['en-US'] = notes;
  } else {
    delete releaseNotes['en-US'];
  }

  const hasReleaseNotes = Object.keys(releaseNotes).length > 0;

  if (hasReleaseNotes) {
    changedApp.releaseNotes = releaseNotes;
  } else {
    delete changedApp.releaseNotes;
  }

  const hasRolloutFraction = rolloutFraction != null;

  if (hasRolloutFraction) {
    changedApp.rolloutFraction = Number(rolloutFraction);
  } else {
    delete changedApp.rolloutFraction;
  }

  return changedApp;
}

// @see https://developers.google.com/android-publisher/getting_started#using_a_service_account
async function askPlayKey(
  session: InitSession,
  packageName: string,
  keyChoice: KeyChoice,
): Promise<void> {
  const ui = session.ui;
  const keychainAccount = `google:${packageName}`;
  const savedKey = await getKeychainSecret(session.keychainRunner, keychainAccount);
  let savedEmail: string | null = null;
  const hasSavedKey = savedKey != null;

  if (hasSavedKey) {
    savedEmail = pickServiceAccountEmail(savedKey);
  }

  const canKeepSavedKey = savedEmail != null && keyChoice == 'keepOrReplace';

  if (canKeepSavedKey) {
    const isSavedKeyKept = await ui.confirm(`Keep the saved Play service account (${savedEmail})?`);

    if (isSavedKeyKept) {
      return;
    }
  }

  ui.step(
    'Play service account: Google Cloud → IAM → Service accounts → Keys → Add key (JSON). Then invite its email in Play Console → Users and permissions.',
  );

  const keyPath = await ui.askFilePath(
    'Path to the Play service account key (.json file, Tab completes)',
    async function findServiceAccountFileProblem(filePath) {
      return findKeyFileProblem(filePath, findServiceAccountProblem);
    },
  );
  const serviceAccountKey = await loadCheckedKeyFile(keyPath, findServiceAccountProblem);

  await saveGoogleCredentials(packageName, serviceAccountKey, session.keychainRunner);

  ui.step(
    `Saved the Play service account ${pickServiceAccountEmail(serviceAccountKey)} in the macOS keychain.\nCheck it: security find-generic-password -s ${KEYCHAIN_SERVICE} -a ${keychainAccount}`,
  );
}

function findServiceAccountProblem(keyFile: string): string | null {
  const isServiceAccountKey = pickServiceAccountEmail(keyFile) != null;

  if (!isServiceAccountKey) {
    return 'That file is not a Google service account key. Download a JSON key from Google Cloud → IAM → Service accounts → Keys.';
  }

  return null;
}

/** The service account's email, or null when the key file is not a service account key. */
function pickServiceAccountEmail(keyFile: string): string | null {
  try {
    const keyFields = pickFields(parseDocument(keyFile, 'Play service account'));
    const hasKeyFields = keyFields != null;

    if (!hasKeyFields) {
      return null;
    }

    const isServiceAccount = keyFields['type'] == 'service_account';
    const hasPrivateKey = pickString(keyFields, 'private_key') != null;
    const isUsableKey = isServiceAccount && hasPrivateKey;

    if (!isUsableKey) {
      return null;
    }

    return pickString(keyFields, 'client_email');
  } catch {
    return null;
  }
}

/** Why the key file at the path cannot be used, or null when it can. */
async function findKeyFileProblem(
  filePath: string,
  findKeyProblem: (keyFile: string) => string | null,
): Promise<string | null> {
  try {
    await loadCheckedKeyFile(filePath, findKeyProblem);

    return null;
  } catch (error) {
    return pickErrorMessage(error);
  }
}

/**
 * The key file's text after the same checks the prompt ran. The file is loaded and checked
 * again here, since it can change between the prompt and the save.
 */
async function loadCheckedKeyFile(
  filePath: string,
  findKeyProblem: (keyFile: string) => string | null,
): Promise<string> {
  const keyFile = await loadKeyFile(filePath);
  const isKeyFileMissing = keyFile == null;

  if (isKeyFileMissing) {
    throw new Error(
      `No readable key file at that path. It must be a file of at most ${KEY_FILE_SIZE_LIMIT / 1024} KB.`,
    );
  }

  const keyProblem = findKeyProblem(keyFile);
  const hasKeyProblem = keyProblem != null;

  if (hasKeyProblem) {
    throw new Error(keyProblem);
  }

  return keyFile;
}

/**
 * The text of a regular file of at most KEY_FILE_SIZE_LIMIT bytes, or null for anything else:
 * a missing path, a folder, a device, a named pipe, an unreadable file, or a bigger file.
 */
async function loadKeyFile(filePath: string): Promise<string | null> {
  try {
    // O_NONBLOCK keeps the open from waiting on a named pipe; the stat check below then refuses it.
    const keyFileHandle = await open(filePath, constants.O_RDONLY | constants.O_NONBLOCK);

    try {
      const keyFileStats = await keyFileHandle.stat();
      const isRegularFile = keyFileStats.isFile();

      if (!isRegularFile) {
        return null;
      }

      // end is inclusive, so the stream stops one byte past the limit. That byte shows a file
      // that is too big, even one that grew after the stat check.
      // @see https://nodejs.org/api/fs.html#filehandlecreatereadstreamoptions
      const keyFileBytes = await buffer(
        keyFileHandle.createReadStream({ start: 0, end: KEY_FILE_SIZE_LIMIT, autoClose: false }),
      );
      const isTooBig = keyFileBytes.length > KEY_FILE_SIZE_LIMIT;

      if (isTooBig) {
        return null;
      }

      return keyFileBytes.toString('utf8');
    } finally {
      await keyFileHandle.close();
    }
  } catch {
    return null;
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

function findWholeNumberProblem(answer: string): string | null {
  const parsedNumber = Number(answer);
  const isWholeNumberAboveZero = Number.isInteger(parsedNumber) && parsedNumber > 0;

  if (!isWholeNumberAboveZero) {
    return 'Type a whole number above 0.';
  }

  return null;
}

function findFractionProblem(answer: string): string | null {
  const fraction = Number(answer);
  const isFractionBetweenZeroAndOne = Number.isFinite(fraction) && fraction > 0 && fraction < 1;

  if (!isFractionBetweenZeroAndOne) {
    return 'Type a number between 0 and 1, such as 0.1 for 10%.';
  }

  return null;
}

function parseReleaseTypeChoice(choice: string): AppReleaseType {
  const isManualRelease = choice == 'manual';

  if (isManualRelease) {
    return 'manual';
  }

  return 'afterApproval';
}

/** The app name in lower-case letters and digits, as Xcode schemes and IDs use it. */
export function safeName(appName: string): string {
  const keptCharacters: string[] = [];

  for (const character of appName.toLowerCase()) {
    const isLetter = character >= 'a' && character <= 'z';
    const isDigit = character >= '0' && character <= '9';

    if (isLetter || isDigit) {
      keptCharacters.push(character);
    }
  }

  return keptCharacters.join('');
}
