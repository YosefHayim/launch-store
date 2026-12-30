import type { AppleCredentials } from '#src/apple/connection/token';
import {
  DIGITS,
  hasOnlyCharacters,
  keepCharacters,
  LETTERS,
  LOWERCASE_LETTERS,
  removeLeadingCharacters,
} from '#src/character-checks';
import { pickErrorMessage } from '#src/unknown-fields';
import type { CliUi, PromptOption } from '#src/cli/ui';
import type { ExpoAppSettings, InitSession, AppStoreApp } from '#src/cli/init/session';

/** A select value no bundle ID can have, since bundle IDs never hold a space. */
const NEW_BUNDLE_ID_CHOICE = 'new bundle ID';

const PACKAGE_NAME_CHARACTERS = `${LETTERS}${DIGITS}_`;

interface BundleIdQuestion {
  appName: string;
  savedBundleId: string | null;
  expoApp: ExpoAppSettings;
  appleCredentials: AppleCredentials | null;
}

// @see https://developer.apple.com/documentation/bundleresources/information-property-list/cfbundleidentifier
export async function askBundleId(
  session: InitSession,
  question: BundleIdQuestion,
): Promise<string> {
  const ui = session.ui;
  const knownBundleId = question.savedBundleId ?? question.expoApp.bundleId;
  const appStoreApps = await findAppStoreApps(session, question.appleCredentials);
  const listedBundleId = await askAppStoreApp(ui, appStoreApps, knownBundleId);

  if (listedBundleId != null) {
    warnWhenAppFileDiffers({
      ui,
      fieldName: 'ios.bundleIdentifier',
      appFileId: question.expoApp.bundleId,
      chosenId: listedBundleId,
    });

    return listedBundleId;
  }

  const newBundleId = await askNewBundleId(ui, question.appName, knownBundleId);

  warnWhenAppFileDiffers({
    ui,
    fieldName: 'ios.bundleIdentifier',
    appFileId: question.expoApp.bundleId,
    chosenId: newBundleId,
  });

  return newBundleId;
}

/** The bundle ID of the App Store app the user picks, or null when none is listed or they want a new one. */
async function askAppStoreApp(
  ui: CliUi,
  appStoreApps: AppStoreApp[],
  knownBundleId: string | null,
): Promise<string | null> {
  if (appStoreApps.length == 0) {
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

  if (pickedBundleId == NEW_BUNDLE_ID_CHOICE) {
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

  if (suggestedBundleId == null) {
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
  if (appleCredentials == null) {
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

function findBundleIdProblem(bundleId: string): string | null {
  const bundleIdParts = bundleId.split('.');
  const hasOnlyValidParts = bundleIdParts.every(function isBundleIdPart(bundleIdPart) {
    return hasOnlyCharacters(bundleIdPart, `${LETTERS}${DIGITS}-`);
  });
  const isBundleId = bundleIdParts.length >= 2 && hasOnlyValidParts;

  if (!isBundleId) {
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
export async function askPackageName(ui: CliUi, question: PackageNameQuestion): Promise<string> {
  let suggestedPackageName = question.savedPackageName ?? question.expoApp.packageName;
  const bundleId = question.bundleId;
  const canSuggestFromBundleId = suggestedPackageName == null && bundleId != null;

  if (canSuggestFromBundleId) {
    suggestedPackageName = createPackageNameSuggestion(bundleId);
  }

  if (suggestedPackageName == null) {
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

  warnWhenAppFileDiffers({
    ui,
    fieldName: 'android.package',
    appFileId: question.expoApp.packageName,
    chosenId: packageName,
  });

  return packageName;
}

/** The bundle ID as a package name, or null when too little of it is left to use. */
export function createPackageNameSuggestion(bundleId: string): string | null {
  const packageParts = bundleId.split('.').map(function pickPackagePart(bundlePart) {
    const usableCharacters = keepCharacters(bundlePart, PACKAGE_NAME_CHARACTERS);

    // Each part of a package name starts with a letter.
    return removeLeadingCharacters(usableCharacters, `${DIGITS}_`);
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
  const packageNameParts = packageName.split('.');
  const hasOnlyValidParts = packageNameParts.every(function isPackageNamePart(packageNamePart) {
    const startsWithLetter = LETTERS.includes(packageNamePart.charAt(0));

    return startsWithLetter && hasOnlyCharacters(packageNamePart, PACKAGE_NAME_CHARACTERS);
  });
  const isPackageName = packageNameParts.length >= 2 && hasOnlyValidParts;

  if (!isPackageName) {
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

interface WarnWhenAppFileDiffersOptions {
  ui: CliUi;
  fieldName: string;
  appFileId: string | null;
  chosenId: string;
}

function warnWhenAppFileDiffers({
  ui,
  fieldName,
  appFileId,
  chosenId,
}: WarnWhenAppFileDiffersOptions): void {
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

  if (domainParts.length == 0) {
    throw new Error(
      `${domain} has no letters to use in an app ID. Enter a domain such as acme.com.`,
    );
  }

  const appNamePart = pickIdPart(appName);

  if (appNamePart.length == 0) {
    return [...domainParts.reverse(), 'app'].join('.');
  }

  return [...domainParts.reverse(), appNamePart].join('.');
}

function listDomainIdParts(domain: string): string[] {
  const webAddress = domain.trim().toLowerCase();
  const [hostName = ''] = removeWebScheme(webAddress).split('/');
  const hostParts = hostName.split('.');

  if (hostParts[0] == 'www') {
    hostParts.shift();
  }

  const idParts = hostParts.map(pickIdPart);

  return idParts.filter(function isUsablePart(idPart) {
    return idPart.length > 0;
  });
}

/** The address without a scheme such as https:// at its start. */
function removeWebScheme(webAddress: string): string {
  const [scheme = '', ...addressParts] = webAddress.split('://');
  const hasScheme = addressParts.length > 0 && hasOnlyCharacters(scheme, LOWERCASE_LETTERS);

  if (!hasScheme) {
    return webAddress;
  }

  return addressParts.join('://');
}

/** The word in lower-case letters and digits, starting with a letter. */
function pickIdPart(word: string): string {
  return removeLeadingCharacters(safeName(word), DIGITS);
}

/** The app name in lower-case letters and digits, as Xcode schemes and IDs use it. */
export function safeName(appName: string): string {
  return keepCharacters(appName.toLowerCase(), `${LOWERCASE_LETTERS}${DIGITS}`);
}
