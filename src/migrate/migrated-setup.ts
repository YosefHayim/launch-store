// What launch migrate reads from another tool: the Launch settings it could fill in,
// plus notes on what moved, what needs a person, and what stayed behind.

import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { safeName } from '#src/cli/init/app-ids';
import type { LaunchSettings } from '#src/settings/launch-settings';
import { parseDocument, pickFields, requireFields } from '#src/unknown-fields';

export type MigrationNoteLevel = 'manual' | 'mapped' | 'skipped' | 'info';

export interface MigrationNote {
  level: MigrationNoteLevel;
  message: string;
}

export interface MigratedSetup {
  settings: LaunchSettings;
  notes: MigrationNote[];
}

/** What another tool knows about the app. An ID that is null leaves that store out. */
interface MigratedApp {
  name: string;
  version: string;
  bundleId: string | null;
  buildNumber: number;
  /** When null, the scheme is made from the app name. */
  scheme: string | null;
  packageName: string | null;
  versionCode: number;
  playTrack: string | null;
  /** The error when the tool knows neither a bundle ID nor a package name. */
  missingAppMessage: string;
}

/** The launch.config.ts settings of an app that comes from another tool. */
export function createMigratedSettings(migratedApp: MigratedApp): LaunchSettings {
  const { name, version, bundleId, packageName } = migratedApp;

  if (bundleId == null && packageName == null) {
    throw new Error(migratedApp.missingAppMessage);
  }

  const settings: LaunchSettings = { name, projectPath: '.' };

  if (bundleId != null) {
    settings.ios = {
      name,
      bundleId,
      version,
      buildNumber: migratedApp.buildNumber,
      scheme: migratedApp.scheme ?? safeName(name),
      projectPath: '.',
    };
  }

  if (packageName != null) {
    settings.android = {
      name,
      packageName,
      version,
      versionCode: migratedApp.versionCode,
      track: migratedApp.playTrack ?? 'production',
      projectPath: '.',
    };
  }

  return settings;
}

/** The file's text, or null when the file is not there. */
export async function loadOptionalFile(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, 'utf8');
  } catch (error) {
    const isMissingFile = error instanceof Error && 'code' in error && error.code == 'ENOENT';

    if (isMissingFile) {
      return null;
    }

    throw error;
  }
}

/** The names in a folder, or an empty list when the folder is not there. */
export async function listFolderNames(folderPath: string): Promise<string[]> {
  try {
    return await readdir(folderPath);
  } catch (error) {
    const isMissingFolder = error instanceof Error && 'code' in error && error.code == 'ENOENT';

    if (isMissingFolder) {
      return [];
    }

    throw error;
  }
}

// @see https://docs.expo.dev/versions/latest/config/app/
/** The expo fields of the project's app.json, or null when the project has no app.json. */
export async function loadExpoAppFields(
  projectFolder: string,
): Promise<Record<string, unknown> | null> {
  const appFile = await loadOptionalFile(join(projectFolder, 'app.json'));

  if (appFile == null) {
    return null;
  }

  const appFields = requireFields(parseDocument(appFile, 'app.json'), 'app.json');

  return pickFields(appFields['expo']) ?? appFields;
}
