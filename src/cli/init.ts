// Interactive setup: one config file and two keychain items.

import { readFile, stat, writeFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';

import { printConfig } from '../launch-settings.ts';
import { saveAppleCredentials, saveGoogleCredentials, systemSecretRunner } from '../keychain.ts';
import type { AndroidConfig, AppReleaseType, IosConfig, LaunchConfig } from '../launch-settings.ts';
import type { CliUi } from './ui.ts';

export interface InitOptions {
  ui: CliUi;
  cwd?: string;
}

export async function runInit(options: InitOptions): Promise<LaunchConfig> {
  const ui = options.ui;
  const cwd = options.cwd ?? process.cwd();
  const defaultName = basename(cwd);

  ui.intro('launch init');

  const platformChoice = await ui.select('What are you shipping?', [
    { value: 'ios', label: 'iOS' },
    { value: 'android', label: 'Android' },
    { value: 'both', label: 'iOS and Android', hint: 'recommended' },
  ]);
  const name = await ui.text('Project name', defaultName);
  const projectPath = await ui.text('Project root', '.');
  const config: LaunchConfig = { name, projectPath };

  const wantsIos = ['ios', 'both'].includes(platformChoice);

  if (wantsIos) {
    config.ios = await askIos(ui, name, projectPath);
  }

  const wantsAndroid = ['android', 'both'].includes(platformChoice);

  if (wantsAndroid) {
    config.android = await askAndroid(ui, name, projectPath);
  }

  const configPath = resolve(cwd, 'launch.config.ts');
  const configExists = await exists(configPath);

  if (configExists) {
    const overwrite = await ui.confirm('launch.config.ts exists. Replace it?');

    if (!overwrite) {
      throw new Error('Cancelled.');
    }
  }

  await writeFile(configPath, printConfig(config), 'utf8');

  ui.note(
    'One-time Apple UI: create the API key in Users and Access → Integrations, create the App Store app record, and accept agreements/tax/banking. launch doctor checks the rest.',
    'Before you ship',
  );
  ui.outro(`Wrote ${configPath}`);

  return config;
}

async function askIos(ui: CliUi, name: string, projectPath: string): Promise<IosConfig> {
  const bundleId = await ui.text('iOS bundle ID', `com.example.${safeName(name)}`);
  const version = await ui.text('iOS version', '1.0.0');
  const buildNumber = await askNumber(ui, 'First iOS build number', 1);
  const scheme = await ui.text('Xcode scheme', safeName(name));
  const releaseChoice = await ui.select('Release after App Store approval?', [
    { value: 'afterApproval', label: 'Yes', hint: 'recommended' },
    { value: 'manual', label: 'No, release manually' },
  ]);
  const releaseType = readReleaseTypeChoice(releaseChoice);

  ui.info('Apple API key');
  const keyId = await ui.text('Key ID');
  const issuerId = await ui.text('Issuer ID');
  const keyInput = await ui.password('.p8 path or private key contents');
  const privateKey = await readPathOrValue(keyInput);

  await saveAppleCredentials({ keyId, issuerId, privateKey }, systemSecretRunner);

  ui.info('Apple key saved in the macOS keychain.');

  return {
    name,
    bundleId,
    version,
    buildNumber,
    scheme,
    projectPath,
    releaseType,
  };
}

async function askAndroid(ui: CliUi, name: string, projectPath: string): Promise<AndroidConfig> {
  const packageName = await ui.text('Android package name', `com.example.${safeName(name)}`);
  const version = await ui.text('Android version name', '1.0.0');
  const versionCode = await askNumber(ui, 'First Android version code', 1);
  const track = await ui.text('Play track', 'production');
  const notes = await ui.text('Release notes for en-US (optional)', '');
  const rolloutText = await ui.text('Staged rollout fraction (optional)', '');

  ui.info('Play service account');
  const serviceAccountInput = await ui.password('service account JSON path or contents');
  const serviceAccountJson = await readPathOrValue(serviceAccountInput);

  await saveGoogleCredentials(packageName, serviceAccountJson, systemSecretRunner);

  ui.info('Play service account saved in the macOS keychain.');

  const config: AndroidConfig = { name, packageName, version, versionCode, track, projectPath };

  const hasReleaseNotes = notes.length > 0;

  if (hasReleaseNotes) {
    config.releaseNotes = { 'en-US': notes };
  }

  const rolloutFraction = readOptionalFraction(rolloutText);

  const hasRolloutFraction = rolloutFraction != null;

  if (hasRolloutFraction) {
    config.rolloutFraction = rolloutFraction;
  }

  return config;
}

async function askNumber(ui: CliUi, message: string, fallback: number): Promise<number> {
  const answer = await ui.text(message, String(fallback));
  const parsed = Number(answer);
  const isWholeNumberAboveZero = Number.isInteger(parsed) && parsed > 0;

  if (!isWholeNumberAboveZero) {
    throw new Error(`${message} must be a whole number above zero.`);
  }

  return parsed;
}

async function readPathOrValue(value: string): Promise<string> {
  const path = resolve(value);
  const pathExists = await exists(path);

  if (pathExists) {
    return readFile(path, 'utf8');
  }

  return value;
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);

    return true;
  } catch {
    return false;
  }
}

function readReleaseTypeChoice(choice: string): AppReleaseType {
  const isManualRelease = choice == 'manual';

  if (isManualRelease) {
    return 'manual';
  }

  return 'afterApproval';
}

function readOptionalFraction(value: string): number | null {
  const isFractionSkipped = value.length == 0;

  if (isFractionSkipped) {
    return null;
  }

  const fraction = Number(value);
  const isFractionBetweenZeroAndOne = Number.isFinite(fraction) && fraction > 0 && fraction < 1;

  if (!isFractionBetweenZeroAndOne) {
    throw new Error('Staged rollout fraction must be a number between 0 and 1.');
  }

  return fraction;
}

function safeName(value: string): string {
  // Matches each run of characters that is not a lowercase letter or digit.
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '');
}
