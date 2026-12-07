// Interactive setup: one config file and two keychain items.

import { readFile, stat, writeFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';

import { createLaunchSettingsFileCode } from '#src/settings/launch-settings';
import { saveAppleCredentials, saveGoogleCredentials, macosKeychainRunner } from '#src/keychain';
import type {
  AndroidAppSettings,
  AppReleaseType,
  IosAppSettings,
  LaunchSettings,
} from '#src/settings/launch-settings';
import type { CliUi } from '#src/cli/ui';

export interface InitCommandRequest {
  ui: CliUi;
  cwd?: string;
}

export async function runInitCommand(request: InitCommandRequest): Promise<LaunchSettings> {
  const ui = request.ui;
  const cwd = request.cwd ?? process.cwd();
  const defaultName = basename(cwd);

  ui.intro('launch init');

  const platformChoice = await ui.select('Which platforms does this app use?', [
    { value: 'ios', label: 'iOS' },
    { value: 'android', label: 'Android' },
    { value: 'both', label: 'iOS and Android', hint: 'recommended' },
  ]);
  const name = await ui.askQuestion('Project name', defaultName);
  const projectPath = await ui.askQuestion('Project root', '.');
  const appId = await askAppId(ui, name);
  const settings: LaunchSettings = { name, projectPath };

  const wantsIos = ['ios', 'both'].includes(platformChoice);

  if (wantsIos) {
    settings.ios = await askIos(ui, { name, appId, projectPath });
  }

  const wantsAndroid = ['android', 'both'].includes(platformChoice);

  if (wantsAndroid) {
    settings.android = await askAndroid(ui, { name, appId, projectPath });
  }

  const settingsPath = resolve(cwd, 'launch.config.ts');
  const hasSettingsFile = await exists(settingsPath);

  if (hasSettingsFile) {
    const overwrite = await ui.confirm('launch.config.ts exists. Replace it?');

    if (!overwrite) {
      throw new Error('Cancelled.');
    }
  }

  await writeFile(settingsPath, createLaunchSettingsFileCode(settings), 'utf8');

  ui.note(
    'One-time Apple UI: create the API key in Users and Access → Integrations, create the App Store app record, and accept agreements/tax/banking. launch doctor checks the rest.',
    'Before you upload',
  );
  ui.outro(`Wrote ${settingsPath}`);

  return settings;
}

/** The answers both apps share. */
interface SharedAppAnswers {
  name: string;
  appId: string;
  projectPath: string;
}

// @see https://developer.apple.com/documentation/bundleresources/information-property-list/cfbundleidentifier
// @see https://developer.android.com/build/configure-app-module
async function askAppId(ui: CliUi, name: string): Promise<string> {
  const domain = await ui.askQuestion('Your domain, used to suggest the app ID', 'example.com');
  const suggestedAppId = createAppIdSuggestion(domain, name);

  ui.warn(
    'The app ID is permanent: after the first upload, App Store Connect and Play never let you change it. Android uses the same ID as iOS.',
  );

  return ui.askQuestion('App ID (iOS bundle ID and Android package name)', suggestedAppId);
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

async function askIos(ui: CliUi, sharedAnswers: SharedAppAnswers): Promise<IosAppSettings> {
  const { name, appId, projectPath } = sharedAnswers;
  const version = await ui.askQuestion('iOS version', '1.0.0');
  const buildNumber = await askNumber(ui, 'First iOS build number', 1);
  const scheme = await ui.askQuestion('Xcode scheme', safeName(name));
  const releaseChoice = await ui.select('Release after App Store approval?', [
    { value: 'afterApproval', label: 'Yes', hint: 'recommended' },
    { value: 'manual', label: 'No, release manually' },
  ]);
  const releaseType = parseReleaseTypeChoice(releaseChoice);

  ui.step('Apple API key');
  const keyId = await ui.askQuestion('Key ID');
  const issuerId = await ui.askQuestion('Issuer ID');
  const privateKeyAnswer = await ui.password('.p8 path or private key contents');
  const privateKey = await loadPathOrPastedSecret(privateKeyAnswer);

  await saveAppleCredentials({ keyId, issuerId, privateKey }, macosKeychainRunner);

  ui.step('Apple key saved in the macOS keychain.');

  return {
    name,
    bundleId: appId,
    version,
    buildNumber,
    scheme,
    projectPath,
    releaseType,
  };
}

async function askAndroid(ui: CliUi, sharedAnswers: SharedAppAnswers): Promise<AndroidAppSettings> {
  const { name, appId, projectPath } = sharedAnswers;
  const packageName = appId;
  const version = await ui.askQuestion('Android version name', '1.0.0');
  const versionCode = await askNumber(ui, 'First Android version code', 1);
  const track = await ui.askQuestion('Play track', 'production');
  const notes = await ui.askQuestion('Release notes for en-US (optional)', '');
  const rolloutAnswer = await ui.askQuestion('Staged rollout fraction (optional)', '');

  ui.step('Play service account');
  const serviceAccountAnswer = await ui.password('service account JSON path or contents');
  const serviceAccountKey = await loadPathOrPastedSecret(serviceAccountAnswer);

  await saveGoogleCredentials(packageName, serviceAccountKey, macosKeychainRunner);

  ui.step('Play service account saved in the macOS keychain.');

  const androidSettings: AndroidAppSettings = {
    name,
    packageName,
    version,
    versionCode,
    track,
    projectPath,
  };

  const hasReleaseNotes = notes.length > 0;

  if (hasReleaseNotes) {
    androidSettings.releaseNotes = { 'en-US': notes };
  }

  const rolloutFraction = parseOptionalFraction(rolloutAnswer);

  const hasRolloutFraction = rolloutFraction != null;

  if (hasRolloutFraction) {
    androidSettings.rolloutFraction = rolloutFraction;
  }

  return androidSettings;
}

async function askNumber(ui: CliUi, message: string, fallback: number): Promise<number> {
  const answer = await ui.askQuestion(message, String(fallback));
  const parsed = Number(answer);
  const isWholeNumberAboveZero = Number.isInteger(parsed) && parsed > 0;

  if (!isWholeNumberAboveZero) {
    throw new Error(`${message} must be a whole number above zero.`);
  }

  return parsed;
}

async function loadPathOrPastedSecret(pathOrSecret: string): Promise<string> {
  const path = resolve(pathOrSecret);
  const pathExists = await exists(path);

  if (pathExists) {
    return readFile(path, 'utf8');
  }

  return pathOrSecret;
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);

    return true;
  } catch {
    return false;
  }
}

function parseReleaseTypeChoice(choice: string): AppReleaseType {
  const isManualRelease = choice == 'manual';

  if (isManualRelease) {
    return 'manual';
  }

  return 'afterApproval';
}

function parseOptionalFraction(fractionAnswer: string): number | null {
  const isFractionSkipped = fractionAnswer.length == 0;

  if (isFractionSkipped) {
    return null;
  }

  const fraction = Number(fractionAnswer);
  const isFractionBetweenZeroAndOne = Number.isFinite(fraction) && fraction > 0 && fraction < 1;

  if (!isFractionBetweenZeroAndOne) {
    throw new Error('Staged rollout fraction must be a number between 0 and 1.');
  }

  return fraction;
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
