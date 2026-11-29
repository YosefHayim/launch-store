// launch.config.ts is plain data. Node 24 runs the TypeScript file directly.

import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import type { AndroidConfig, AppReleaseType, IosConfig, LaunchConfig } from './types.ts';

export function defineConfig(config: LaunchConfig): LaunchConfig {
  return readConfig(config);
}

export async function loadConfig(configPath?: string): Promise<LaunchConfig> {
  const fullPath = resolve(process.cwd(), configPath ?? 'launch.config.ts');
  const loaded = (await import(pathToFileURL(fullPath).href)) as { default?: unknown };
  const candidate = loaded.default;
  const isMissing = candidate == null;

  if (isMissing) {
    throw new Error(`${fullPath} needs a default export from defineConfig(...).`);
  }

  return readConfig(candidate);
}

function readConfig(candidate: unknown): LaunchConfig {
  const fields = readRecord(candidate, 'launch.config.ts');
  const name = readText(fields['name'], 'name');
  const projectPath = readText(fields['projectPath'], 'projectPath');
  const ios = readOptional(fields['ios'], readIos);
  const android = readOptional(fields['android'], readAndroid);
  const hasPlatform = [ios, android].some(function isPresent(section) {
    return section != null;
  });

  if (!hasPlatform) {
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
  const fields = readRecord(candidate, 'ios');
  const releaseType = readReleaseType(fields['releaseType']);

  return {
    name: readText(fields['name'], 'ios.name'),
    bundleId: readText(fields['bundleId'], 'ios.bundleId'),
    version: readText(fields['version'], 'ios.version'),
    buildNumber: readWholeNumber(fields['buildNumber'], 'ios.buildNumber'),
    scheme: readText(fields['scheme'], 'ios.scheme'),
    projectPath: readText(fields['projectPath'], 'ios.projectPath'),
    ...(releaseType == null ? {} : { releaseType }),
  };
}

function readAndroid(candidate: unknown): AndroidConfig {
  const fields = readRecord(candidate, 'android');
  const releaseNotes = readReleaseNotes(fields['releaseNotes']);
  const rolloutFraction = readRolloutFraction(fields['rolloutFraction']);

  return {
    name: readText(fields['name'], 'android.name'),
    packageName: readText(fields['packageName'], 'android.packageName'),
    version: readText(fields['version'], 'android.version'),
    versionCode: readWholeNumber(fields['versionCode'], 'android.versionCode'),
    track: readText(fields['track'], 'android.track'),
    projectPath: readText(fields['projectPath'], 'android.projectPath'),
    ...(releaseNotes == null ? {} : { releaseNotes }),
    ...(rolloutFraction == null ? {} : { rolloutFraction }),
  };
}

function readOptional<Section>(
  candidate: unknown,
  reader: (value: unknown) => Section,
): Section | null {
  if (candidate == null) {
    return null;
  }

  return reader(candidate);
}

function readReleaseType(candidate: unknown): AppReleaseType | null {
  if (candidate == null) {
    return null;
  }

  const isSupported = isReleaseType(candidate);

  if (!isSupported) {
    throw new Error('ios.releaseType must be manual or afterApproval.');
  }

  return candidate;
}

function isReleaseType(candidate: unknown): candidate is AppReleaseType {
  if (typeof candidate != 'string') {
    return false;
  }

  return ['manual', 'afterApproval'].includes(candidate);
}

function readReleaseNotes(candidate: unknown): Record<string, string> | null {
  if (candidate == null) {
    return null;
  }

  if (typeof candidate != 'object') {
    throw new Error('android.releaseNotes must be an object of locale and note pairs.');
  }

  if (candidate == null) {
    throw new Error('android.releaseNotes must be an object of locale and note pairs.');
  }

  if (Array.isArray(candidate)) {
    throw new Error('android.releaseNotes must be an object of locale and note pairs.');
  }

  const notes = candidate as Record<string, unknown>;
  const cleaned: Record<string, string> = {};

  for (const [locale, note] of Object.entries(notes)) {
    if (typeof note != 'string') {
      throw new Error(`android.releaseNotes.${locale} must be text.`);
    }

    if (note.length == 0) {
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

  if (typeof candidate != 'number') {
    throw new Error('android.rolloutFraction must be a number between 0 and 1.');
  }

  if (candidate <= 0) {
    throw new Error('android.rolloutFraction must be a number between 0 and 1.');
  }

  if (candidate >= 1) {
    throw new Error('android.rolloutFraction must be a number between 0 and 1.');
  }

  return candidate;
}

function readRecord(candidate: unknown, label: string): Record<string, unknown> {
  if (typeof candidate != 'object') {
    throw new Error(`${label} must be an object.`);
  }

  if (candidate == null) {
    throw new Error(`${label} must be an object.`);
  }

  if (Array.isArray(candidate)) {
    throw new Error(`${label} must be an object.`);
  }

  return candidate as Record<string, unknown>;
}

function readText(candidate: unknown, fieldName: string): string {
  if (typeof candidate != 'string') {
    throw new Error(`${fieldName} must be text.`);
  }

  if (candidate.length == 0) {
    throw new Error(`${fieldName} is required.`);
  }

  return candidate;
}

function readWholeNumber(candidate: unknown, fieldName: string): number {
  if (typeof candidate != 'number') {
    throw new Error(`${fieldName} must be a whole number above zero.`);
  }

  if (!Number.isInteger(candidate)) {
    throw new Error(`${fieldName} must be a whole number above zero.`);
  }

  if (candidate < 1) {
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
