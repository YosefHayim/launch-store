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

  if (candidate == null) {
    throw new Error(`${fullPath} needs a default export from defineConfig(...).`);
  }

  return readConfig(candidate);
}

function readConfig(candidate: unknown): LaunchConfig {
  const fields = readObject(candidate, 'launch.config.ts');
  const name = requireText(fields, 'name', 'name');
  const projectPath = requireText(fields, 'projectPath', 'projectPath');
  const iosValue = fields['ios'];
  const androidValue = fields['android'];
  let ios: IosConfig | null = null;
  let android: AndroidConfig | null = null;

  if (iosValue != null) {
    ios = readIos(iosValue);
  }

  if (androidValue != null) {
    android = readAndroid(androidValue);
  }

  if (ios == null && android == null) {
    throw new Error('launch.config.ts needs an ios or android block.');
  }

  return {
    name,
    projectPath,
    ...(ios == null ? {} : { ios }),
    ...(android == null ? {} : { android }),
  };
}

function readIos(candidate: unknown): IosConfig {
  const fields = readObject(candidate, 'ios');
  const releaseType = readReleaseType(fields['releaseType']);

  return {
    name: requireText(fields, 'name', 'ios.name'),
    bundleId: requireText(fields, 'bundleId', 'ios.bundleId'),
    version: requireText(fields, 'version', 'ios.version'),
    buildNumber: readWholeNumber(fields['buildNumber'], 'ios.buildNumber'),
    scheme: requireText(fields, 'scheme', 'ios.scheme'),
    projectPath: requireText(fields, 'projectPath', 'ios.projectPath'),
    ...(releaseType == null ? {} : { releaseType }),
  };
}

function readAndroid(candidate: unknown): AndroidConfig {
  const fields = readObject(candidate, 'android');
  const releaseNotes = readReleaseNotes(fields['releaseNotes']);
  const rolloutFraction = readRolloutFraction(fields['rolloutFraction']);

  return {
    name: requireText(fields, 'name', 'android.name'),
    packageName: requireText(fields, 'packageName', 'android.packageName'),
    version: requireText(fields, 'version', 'android.version'),
    versionCode: readWholeNumber(fields['versionCode'], 'android.versionCode'),
    track: requireText(fields, 'track', 'android.track'),
    projectPath: requireText(fields, 'projectPath', 'android.projectPath'),
    ...(releaseNotes == null ? {} : { releaseNotes }),
    ...(rolloutFraction == null ? {} : { rolloutFraction }),
  };
}

function readReleaseType(candidate: unknown): AppReleaseType | null {
  if (candidate == null) {
    return null;
  }

  if (candidate == 'manual') {
    return 'manual';
  }

  if (candidate == 'afterApproval') {
    return 'afterApproval';
  }

  throw new Error('ios.releaseType must be manual or afterApproval.');
}

function readReleaseNotes(candidate: unknown): Record<string, string> | null {
  if (candidate == null) {
    return null;
  }

  const fields = readObject(candidate, 'android.releaseNotes');
  const cleaned: Record<string, string> = {};

  for (const [locale, note] of Object.entries(fields)) {
    if (typeof note != 'string' || note.length == 0) {
      throw new Error(`android.releaseNotes.${locale} must be text.`);
    }

    cleaned[locale] = note;
  }

  return cleaned;
}

function readRolloutFraction(candidate: unknown): number | null {
  if (candidate == null) {
    return null;
  }

  if (typeof candidate != 'number' || candidate <= 0 || candidate >= 1) {
    throw new Error('android.rolloutFraction must be a number between 0 and 1.');
  }

  return candidate;
}

function requireText(fields: Record<string, unknown>, name: string, label: string): string {
  const value = readText(fields, name);

  if (value == null) {
    throw new Error(`${label} is required.`);
  }

  return value;
}

function readWholeNumber(candidate: unknown, fieldName: string): number {
  if (typeof candidate != 'number' || !Number.isInteger(candidate) || candidate < 1) {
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

  if (config.ios != null) {
    const ios = config.ios;

    lines.push(
      '  ios: {',
      `    name: ${JSON.stringify(ios.name)},`,
      `    bundleId: ${JSON.stringify(ios.bundleId)},`,
      `    version: ${JSON.stringify(ios.version)},`,
      `    buildNumber: ${ios.buildNumber},`,
      `    scheme: ${JSON.stringify(ios.scheme)},`,
      `    projectPath: ${JSON.stringify(ios.projectPath)},`,
    );

    if (ios.releaseType != null) {
      lines.push(`    releaseType: ${JSON.stringify(ios.releaseType)},`);
    }

    lines.push('  },');
  }

  if (config.android != null) {
    const android = config.android;

    lines.push(
      '  android: {',
      `    name: ${JSON.stringify(android.name)},`,
      `    packageName: ${JSON.stringify(android.packageName)},`,
      `    version: ${JSON.stringify(android.version)},`,
      `    versionCode: ${android.versionCode},`,
      `    track: ${JSON.stringify(android.track)},`,
      `    projectPath: ${JSON.stringify(android.projectPath)},`,
    );

    if (android.releaseNotes != null) {
      lines.push(`    releaseNotes: ${JSON.stringify(android.releaseNotes)},`);
    }

    if (android.rolloutFraction != null) {
      lines.push(`    rolloutFraction: ${android.rolloutFraction},`);
    }

    lines.push('  },');
  }

  lines.push('});', '');

  return lines.join('\n');
}
