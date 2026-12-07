// launch.config.ts is plain data. Node 24 runs the TypeScript file directly.

import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { readObject, readText } from './unknown-fields.ts';

export type Platform = 'ios' | 'android';

export type AppReleaseType = 'manual' | 'afterApproval';

export interface IosConfig {
  name: string;
  bundleId: string;
  version: string;
  buildNumber: number;
  scheme: string;
  projectPath: string;
  releaseType?: AppReleaseType;
}

export interface AndroidConfig {
  name: string;
  packageName: string;
  version: string;
  versionCode: number;
  track: string;
  projectPath: string;
  releaseNotes?: Record<string, string>;
  rolloutFraction?: number;
}

export interface LaunchConfig {
  name: string;
  projectPath: string;
  ios?: IosConfig;
  android?: AndroidConfig;
}

export function defineConfig(config: LaunchConfig): LaunchConfig {
  return readConfig(config);
}

export async function loadConfig(configPath?: string): Promise<LaunchConfig> {
  const fullPath = resolve(process.cwd(), configPath ?? 'launch.config.ts');
  const loaded: unknown = await import(pathToFileURL(fullPath).href);
  const fields = readObject(loaded, 'launch.config.ts module');
  const candidate = fields['default'];

  const hasDefaultExport = candidate != null;

  if (!hasDefaultExport) {
    throw new Error(`${fullPath} needs a default export from defineConfig(...).`);
  }

  return readConfig(candidate);
}

function readConfig(candidate: unknown): LaunchConfig {
  const fields = readObject(candidate, 'launch.config.ts');
  const name = requireText(fields, 'name', 'name');
  const projectPath = requireText(fields, 'projectPath', 'projectPath');
  const iosApp = readIos(fields['ios']);
  const androidApp = readAndroid(fields['android']);
  const hasNoApp = iosApp == null && androidApp == null;

  if (hasNoApp) {
    throw new Error('launch.config.ts needs an ios or android block.');
  }

  const settings: LaunchConfig = { name, projectPath };
  const hasIosApp = iosApp != null;

  if (hasIosApp) {
    settings.ios = iosApp;
  }

  const hasAndroidApp = androidApp != null;

  if (hasAndroidApp) {
    settings.android = androidApp;
  }

  return settings;
}

function readIos(candidate: unknown): IosConfig | null {
  const isMissing = candidate == null;

  if (isMissing) {
    return null;
  }

  const fields = readObject(candidate, 'ios');
  const releaseType = readReleaseType(fields['releaseType']);
  const iosApp: IosConfig = {
    name: requireText(fields, 'name', 'ios.name'),
    bundleId: requireText(fields, 'bundleId', 'ios.bundleId'),
    version: requireText(fields, 'version', 'ios.version'),
    buildNumber: readWholeNumber(fields['buildNumber'], 'ios.buildNumber'),
    scheme: requireText(fields, 'scheme', 'ios.scheme'),
    projectPath: requireText(fields, 'projectPath', 'ios.projectPath'),
  };
  const hasReleaseType = releaseType != null;

  if (hasReleaseType) {
    iosApp.releaseType = releaseType;
  }

  return iosApp;
}

function readAndroid(candidate: unknown): AndroidConfig | null {
  const isMissing = candidate == null;

  if (isMissing) {
    return null;
  }

  const fields = readObject(candidate, 'android');
  const releaseNotes = readReleaseNotes(fields['releaseNotes']);
  const rolloutFraction = readRolloutFraction(fields['rolloutFraction']);
  const androidApp: AndroidConfig = {
    name: requireText(fields, 'name', 'android.name'),
    packageName: requireText(fields, 'packageName', 'android.packageName'),
    version: requireText(fields, 'version', 'android.version'),
    versionCode: readWholeNumber(fields['versionCode'], 'android.versionCode'),
    track: requireText(fields, 'track', 'android.track'),
    projectPath: requireText(fields, 'projectPath', 'android.projectPath'),
  };
  const hasReleaseNotes = releaseNotes != null;

  if (hasReleaseNotes) {
    androidApp.releaseNotes = releaseNotes;
  }

  const hasRolloutFraction = rolloutFraction != null;

  if (hasRolloutFraction) {
    androidApp.rolloutFraction = rolloutFraction;
  }

  return androidApp;
}

function readReleaseType(candidate: unknown): AppReleaseType | null {
  switch (candidate) {
    case undefined:
    case null:
      return null;
    case 'manual':
    case 'afterApproval':
      return candidate;
    default:
      throw new Error('ios.releaseType must be manual or afterApproval.');
  }
}

export function requireIosApp(settings: LaunchConfig): IosConfig {
  const iosApp = settings.ios;
  const hasNoIosApp = iosApp == null;

  if (hasNoIosApp) {
    throw new Error('launch.config.ts has no ios block.');
  }

  return iosApp;
}

export function requireAndroidApp(settings: LaunchConfig): AndroidConfig {
  const androidApp = settings.android;
  const hasNoAndroidApp = androidApp == null;

  if (hasNoAndroidApp) {
    throw new Error('launch.config.ts has no android block.');
  }

  return androidApp;
}

function readReleaseNotes(candidate: unknown): Record<string, string> | null {
  const hasReleaseNotes = candidate != null;

  if (!hasReleaseNotes) {
    return null;
  }

  const fields = readObject(candidate, 'android.releaseNotes');
  const cleaned: Record<string, string> = {};

  for (const [locale, note] of Object.entries(fields)) {
    const isReleaseNoteText = typeof note == 'string' && note.length > 0;

    if (!isReleaseNoteText) {
      throw new Error(`android.releaseNotes.${locale} must be text.`);
    }

    cleaned[locale] = note;
  }

  return cleaned;
}

function readRolloutFraction(candidate: unknown): number | null {
  const hasRolloutFraction = candidate != null;

  if (!hasRolloutFraction) {
    return null;
  }

  const isFractionBetweenZeroAndOne =
    typeof candidate == 'number' && candidate > 0 && candidate < 1;

  if (!isFractionBetweenZeroAndOne) {
    throw new Error('android.rolloutFraction must be a number between 0 and 1.');
  }

  return candidate;
}

function requireText(fields: Record<string, unknown>, name: string, label: string): string {
  const value = readText(fields, name);

  const hasFieldText = value != null;

  if (!hasFieldText) {
    throw new Error(`${label} is required.`);
  }

  return value;
}

function readWholeNumber(candidate: unknown, fieldName: string): number {
  const isWholeNumberAboveZero =
    typeof candidate == 'number' && Number.isInteger(candidate) && candidate >= 1;

  if (!isWholeNumberAboveZero) {
    throw new Error(`${fieldName} must be a whole number above zero.`);
  }

  return candidate;
}

export function printConfig(config: LaunchConfig): string {
  const lines: string[] = [
    "import { defineConfig } from 'launch-store';",
    '',
    'export default defineConfig({',
    `  name: ${JSON.stringify(config.name)},`,
    `  projectPath: ${JSON.stringify(config.projectPath)},`,
  ];

  const iosApp = config.ios;
  const hasIosApp = iosApp != null;

  if (hasIosApp) {
    lines.push(
      '  ios: {',
      `    name: ${JSON.stringify(iosApp.name)},`,
      `    bundleId: ${JSON.stringify(iosApp.bundleId)},`,
      `    version: ${JSON.stringify(iosApp.version)},`,
      `    buildNumber: ${iosApp.buildNumber},`,
      `    scheme: ${JSON.stringify(iosApp.scheme)},`,
      `    projectPath: ${JSON.stringify(iosApp.projectPath)},`,
    );

    const releaseType = iosApp.releaseType;
    const hasReleaseType = releaseType != null;

    if (hasReleaseType) {
      lines.push(`    releaseType: ${JSON.stringify(releaseType)},`);
    }

    lines.push('  },');
  }

  const androidApp = config.android;
  const hasAndroidApp = androidApp != null;

  if (hasAndroidApp) {
    lines.push(
      '  android: {',
      `    name: ${JSON.stringify(androidApp.name)},`,
      `    packageName: ${JSON.stringify(androidApp.packageName)},`,
      `    version: ${JSON.stringify(androidApp.version)},`,
      `    versionCode: ${androidApp.versionCode},`,
      `    track: ${JSON.stringify(androidApp.track)},`,
      `    projectPath: ${JSON.stringify(androidApp.projectPath)},`,
    );

    const releaseNotes = androidApp.releaseNotes;
    const hasReleaseNotes = releaseNotes != null;

    if (hasReleaseNotes) {
      lines.push(`    releaseNotes: ${JSON.stringify(releaseNotes)},`);
    }

    const rolloutFraction = androidApp.rolloutFraction;
    const hasRolloutFraction = rolloutFraction != null;

    if (hasRolloutFraction) {
      lines.push(`    rolloutFraction: ${rolloutFraction},`);
    }

    lines.push('  },');
  }

  lines.push('});', '');

  return lines.join('\n');
}
