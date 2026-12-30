// launch migrate reads an EAS or fastlane setup from disk and writes launch.config.ts
// plus migration-report.md. It never copies passwords, tokens, or env values: only
// key names, file paths, and the key alias move over.

import { mkdir, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { loadEasSetup } from '#src/migrate/eas-setup';
import { loadFastlaneSetup } from '#src/migrate/fastlane-setup';
import {
  loadOptionalFile,
  type MigratedSetup,
  type MigrationNote,
  type MigrationNoteLevel,
} from '#src/migrate/migrated-setup';
import { createLaunchSettingsFileCode } from '#src/settings/settings-file';
import { type LaunchSettings, parseLaunchSettings } from '#src/settings/launch-settings';
import { rejectExtraWords, usageError } from '#src/cli/command-arguments';
import { type CommandReport, runReportedCommand } from '#src/cli/command-report';
import type { CliUi } from '#src/cli/ui';

export type MigratedToolName = 'eas' | 'fastlane';

export interface MigrationTarget {
  outFolder: string | null;
  dryRun: boolean;
  force: boolean;
}

export interface MigrateCommandRequest {
  ui: CliUi;
  out?: (message: string) => void;
  migratedTool: MigratedToolName;
  projectFolder?: string;
  migrationTarget: MigrationTarget;
  isAgentReportRequested?: boolean;
}

interface MigrationReportSection {
  level: MigrationNoteLevel;
  title: string;
  label: string;
}

const MIGRATION_REPORT_SECTIONS: MigrationReportSection[] = [
  { level: 'manual', title: 'Needs your attention', label: 'MANUAL' },
  { level: 'mapped', title: 'Mapped automatically', label: 'OK' },
  { level: 'skipped', title: 'Skipped (left as-is)', label: 'SKIP' },
  { level: 'info', title: 'For your information', label: 'INFO' },
];

const SETTINGS_FILE_NAME = 'launch.config.ts';
const MIGRATION_REPORT_FILE_NAME = 'migration-report.md';

export function parseMigrateArguments(commandArguments: string[]) {
  const { values: flags, positionals: words } = parseArgs({
    args: commandArguments,
    allowPositionals: true,
    options: {
      out: { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
      force: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
    },
  });
  const migratedTool = parseMigratedToolName(words[0]);

  rejectExtraWords(words, 1);

  return {
    migratedTool,
    migrationTarget: {
      outFolder: flags.out ?? null,
      dryRun: flags['dry-run'],
      force: flags.force,
    },
    isAgentReportRequested: flags.json,
  };
}

function parseMigratedToolName(toolName: string | undefined): MigratedToolName {
  switch (toolName) {
    case 'eas':
    case 'fastlane':
      return toolName;
    default:
      throw usageError('migrate needs eas or fastlane.');
  }
}

export function runMigrateCommand(migrateCommand: MigrateCommandRequest): Promise<void> {
  return runReportedCommand('migrate', migrateCommand, migrateSetup);
}

async function migrateSetup(migrateCommand: MigrateCommandRequest): Promise<CommandReport> {
  const migrationTarget = migrateCommand.migrationTarget;
  const projectFolder = resolve(migrateCommand.projectFolder ?? process.cwd());
  const outFolder = resolve(migrationTarget.outFolder ?? projectFolder);

  migrateCommand.ui.intro(`launch migrate ${migrateCommand.migratedTool}`);

  const migratedSetup = await loadMigratedSetup(migrateCommand.migratedTool, projectFolder);
  const settings = parseLaunchSettings(migratedSetup.settings);
  const projectPath = relative(outFolder, projectFolder);
  const isProjectOutsideOutFolder = projectPath != '';

  if (isProjectOutsideOutFolder) {
    setProjectPaths(settings, projectPath);
  }

  const settingsPath = join(outFolder, SETTINGS_FILE_NAME);
  const reportPath = join(outFolder, MIGRATION_REPORT_FILE_NAME);
  const existingSettingsFile = await loadOptionalFile(settingsPath);
  const isSettingsFileKept = existingSettingsFile != null && !migrationTarget.force;
  const writtenPaths: string[] = [reportPath];
  const keptPaths: string[] = [];

  if (isSettingsFileKept) {
    keptPaths.push(settingsPath);
  } else {
    writtenPaths.unshift(settingsPath);
  }

  if (!migrationTarget.dryRun) {
    await mkdir(outFolder, { recursive: true });

    if (!isSettingsFileKept) {
      await writeFile(settingsPath, createLaunchSettingsFileCode(settings), 'utf8');
    }

    const migrationReport = createMigrationReport(
      migrateCommand.migratedTool,
      migratedSetup.notes,
      isSettingsFileKept,
    );

    await writeFile(reportPath, migrationReport, 'utf8');
  }

  migrateCommand.ui.note(listNoteLines(migratedSetup.notes).join('\n'), 'Migration notes');

  const agentFields = {
    source: migrateCommand.migratedTool,
    written: writtenPaths,
    skipped: keptPaths,
    notes: migratedSetup.notes,
    dryRun: migrationTarget.dryRun,
  };

  if (migrationTarget.dryRun) {
    let plannedWrite = `would write ${settingsPath}`;

    if (isSettingsFileKept) {
      plannedWrite = `${settingsPath} exists - re-run with --force to overwrite`;
    }

    return {
      agentFields,
      noteTitle: 'Dry run',
      noteLines: [plannedWrite],
      closingLine: `Dry run - nothing written. ${MIGRATION_REPORT_FILE_NAME} would summarize this migration.`,
    };
  }

  const receiptLines = writtenPaths.map(function describeWrittenPath(writtenPath) {
    return `[OK] wrote ${writtenPath}`;
  });

  for (const keptPath of keptPaths) {
    receiptLines.push(`[SKIP] kept ${keptPath} (exists - use --force to overwrite)`);
  }

  let closingLine = 'Migrated. Review the files, then run launch doctor to check your setup.';

  if (isSettingsFileKept) {
    closingLine =
      'Migrated (some files kept). Review the files, then run launch doctor to check your setup.';
  }

  return { agentFields, noteTitle: 'Files', noteLines: receiptLines, closingLine };
}

async function loadMigratedSetup(
  migratedTool: MigratedToolName,
  projectFolder: string,
): Promise<MigratedSetup> {
  switch (migratedTool) {
    case 'eas':
      return loadEasSetup(projectFolder);
    case 'fastlane':
      return loadFastlaneSetup(projectFolder);
  }
}

/** Points every projectPath at the app folder when launch.config.ts goes to another folder. */
function setProjectPaths(settings: LaunchSettings, projectPath: string): void {
  settings.projectPath = projectPath;

  const iosApp = settings.ios;

  if (iosApp != null) {
    iosApp.projectPath = projectPath;
  }

  const androidApp = settings.android;

  if (androidApp != null) {
    androidApp.projectPath = projectPath;
  }
}

function pickMigratedToolLabel(migratedTool: MigratedToolName): string {
  switch (migratedTool) {
    case 'eas':
      return 'EAS (eas.json)';
    case 'fastlane':
      return 'fastlane';
  }
}

/** The notes as [LABEL] lines, grouped the way migration-report.md groups them. */
function listNoteLines(notes: MigrationNote[]): string[] {
  const noteLines: string[] = [];

  for (const section of MIGRATION_REPORT_SECTIONS) {
    for (const note of notes) {
      if (note.level == section.level) {
        noteLines.push(`[${section.label}] ${note.message}`);
      }
    }
  }

  return noteLines;
}

function createMigrationReport(
  migratedTool: MigratedToolName,
  notes: MigrationNote[],
  isSettingsFileKept: boolean,
): string {
  const reportLines = [
    '# Launch migration report',
    '',
    `Migrated from **${pickMigratedToolLabel(migratedTool)}**.`,
    '',
    '## Files',
    '',
  ];

  if (isSettingsFileKept) {
    reportLines.push(`- ${SETTINGS_FILE_NAME}: kept (exists - use --force to overwrite)`);
  } else {
    reportLines.push(`- ${SETTINGS_FILE_NAME}: written`);
  }

  for (const section of MIGRATION_REPORT_SECTIONS) {
    const sectionNotes = notes.filter(function isInSection(note) {
      return note.level == section.level;
    });

    if (sectionNotes.length > 0) {
      reportLines.push('', `## ${section.title}`, '');

      for (const note of sectionNotes) {
        reportLines.push(`- [${section.label}] ${note.message}`);
      }
    }
  }

  reportLines.push('');

  return reportLines.join('\n');
}
