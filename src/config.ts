// launch.config.ts is plain data. Node 24 runs the TypeScript file directly.

import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

import type { AndroidConfig, IosConfig, LaunchConfig } from './types.ts';

export function defineConfig(config: LaunchConfig): LaunchConfig {
  return readConfig(config);
}

export async function loadConfig(configPath?: string): Promise<LaunchConfig> {
  const fullPath = resolve(process.cwd(), configPath ?? 'launch.config.ts');
  const module = (await import(pathToFileURL(fullPath).href)) as { default?: unknown };
  const candidate = module.default;

  if (candidate == null) {
    throw new Error(`${fullPath} needs a default export from defineConfig(...).`);
  }

  return readConfig(candidate);
}

function readConfig(candidate: unknown): LaunchConfig {
  const record = readRecord(candidate, 'launch.config.ts');
  const name = readText(record['name'], 'name');
  const projectPath = readText(record['projectPath'], 'projectPath');
  const ios = readOptional(record['ios'], readIos);
  const android = readOptional(record['android'], readAndroid);
  const hasPlatform = ios != null || android != null;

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
  const record = readRecord(candidate, 'ios');

  return {
    name: readText(record['name'], 'ios.name'),
    bundleId: readText(record['bundleId'], 'ios.bundleId'),
    version: readText(record['version'], 'ios.version'),
    buildNumber: readWholeNumber(record['buildNumber'], 'ios.buildNumber'),
    scheme: readText(record['scheme'], 'ios.scheme'),
    projectPath: readText(record['projectPath'], 'ios.projectPath'),
  };
}

function readAndroid(candidate: unknown): AndroidConfig {
  const record = readRecord(candidate, 'android');

  return {
    name: readText(record['name'], 'android.name'),
    packageName: readText(record['packageName'], 'android.packageName'),
    version: readText(record['version'], 'android.version'),
    versionCode: readWholeNumber(record['versionCode'], 'android.versionCode'),
    track: readText(record['track'], 'android.track'),
    projectPath: readText(record['projectPath'], 'android.projectPath'),
  };
}

function readOptional<T>(candidate: unknown, reader: (value: unknown) => T): T | null {
  if (candidate == null) {
    return null;
  }

  return reader(candidate);
}

function readRecord(candidate: unknown, label: string): Record<string, unknown> {
  if (typeof candidate !== 'object' || candidate === null || Array.isArray(candidate)) {
    throw new Error(`${label} must be an object.`);
  }

  return candidate as Record<string, unknown>;
}

function readText(candidate: unknown, fieldName: string): string {
  if (typeof candidate !== 'string') {
    throw new Error(`${fieldName} must be text.`);
  }

  if (candidate.length === 0) {
    throw new Error(`${fieldName} is required.`);
  }

  return candidate;
}

function readWholeNumber(candidate: unknown, fieldName: string): number {
  if (typeof candidate !== 'number' || !Number.isInteger(candidate) || candidate < 1) {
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
      '  },',
    );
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
      '  },',
    );
  }

  lines.push('});', '');

  return lines.join('\n');
}
