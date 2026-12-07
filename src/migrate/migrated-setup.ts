// What launch migrate reads from another tool: the Launch settings it could fill in,
// plus notes on what moved, what needs a person, and what stayed behind.

import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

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
  const hasNoAppFile = appFile == null;

  if (hasNoAppFile) {
    return null;
  }

  const appFields = requireFields(parseDocument(appFile, 'app.json'), 'app.json');

  return pickFields(appFields['expo']) ?? appFields;
}
