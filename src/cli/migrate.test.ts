import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { parseDocument, requireFields } from '#src/unknown-fields';
import { type MigrationTarget, runMigrateCommand } from '#src/cli/migrate';
import { createQuietUi } from '#src/cli/ui.fake';

const WRITE_IN_PROJECT: MigrationTarget = { outFolder: null, dryRun: false, force: false };

describe('runMigrateCommand', function describeMigrateCommand() {
  let workFolder: string;
  let projectFolder: string;
  let settingsPath: string;
  let reportPath: string;
  let agentMessages: string[];

  beforeEach(async function createExpoProject() {
    workFolder = await mkdtemp(join(tmpdir(), 'launch-migrate-command-'));
    projectFolder = join(workFolder, 'app');
    settingsPath = join(projectFolder, 'launch.config.ts');
    reportPath = join(projectFolder, 'migration-report.md');
    agentMessages = [];

    await mkdir(projectFolder, { recursive: true });
    await writeFile(
      join(projectFolder, 'app.json'),
      JSON.stringify({ expo: { name: 'Demo', ios: { bundleIdentifier: 'com.acme.demo' } } }),
      'utf8',
    );
    await writeFile(
      join(projectFolder, 'eas.json'),
      JSON.stringify({ build: { production: { env: { API_TOKEN: 'token-should-stay-behind' } } } }),
      'utf8',
    );
  });

  afterEach(async function deleteExpoProject() {
    await rm(workFolder, { recursive: true, force: true });
  });

  function collectAgentMessage(message: string): void {
    agentMessages.push(message);
  }

  function pickAgentReport(): Record<string, unknown> {
    return requireFields(parseDocument(agentMessages[0] ?? '', 'migrate json'), 'migrate json');
  }

  it('writes launch.config.ts and migration-report.md without secrets', async function migrateExpoProject() {
    await runMigrateCommand({
      ui: createQuietUi(false),
      migratedTool: 'eas',
      projectFolder,
      migrationTarget: WRITE_IN_PROJECT,
    });

    const settingsCode = await readFile(settingsPath, 'utf8');
    const migrationReport = await readFile(reportPath, 'utf8');

    assert.ok(settingsCode.includes('com.acme.demo'));
    assert.ok(migrationReport.includes('Migrated from **EAS (eas.json)**.'));
    assert.ok(migrationReport.includes('- launch.config.ts: written'));
    assert.ok(migrationReport.includes('## Needs your attention'));
    assert.ok(migrationReport.includes('API_TOKEN'));
    assert.ok(!settingsCode.includes('should-stay-behind'));
    assert.ok(!migrationReport.includes('should-stay-behind'));
  });

  it('writes nothing on a dry run', async function previewMigration() {
    await runMigrateCommand({
      ui: createQuietUi(false),
      out: collectAgentMessage,
      migratedTool: 'eas',
      projectFolder,
      migrationTarget: { outFolder: null, dryRun: true, force: false },
      isAgentReportRequested: true,
    });

    const agentReport = pickAgentReport();

    assert.equal(agentReport['dryRun'], true);
    assert.deepEqual(agentReport['written'], [settingsPath, reportPath]);
    assert.equal(existsSync(settingsPath), false);
    assert.equal(existsSync(reportPath), false);
  });

  it('keeps an existing launch.config.ts unless --force is given', async function keepExistingSettings() {
    await writeFile(settingsPath, '// hand-written settings\n', 'utf8');

    await runMigrateCommand({
      ui: createQuietUi(false),
      out: collectAgentMessage,
      migratedTool: 'eas',
      projectFolder,
      migrationTarget: WRITE_IN_PROJECT,
      isAgentReportRequested: true,
    });

    const agentReport = pickAgentReport();

    assert.deepEqual(Object.keys(agentReport).sort(), [
      'command',
      'dryRun',
      'notes',
      'schemaVersion',
      'skipped',
      'source',
      'written',
    ]);
    assert.equal(agentReport['source'], 'eas');
    assert.deepEqual(agentReport['written'], [reportPath]);
    assert.deepEqual(agentReport['skipped'], [settingsPath]);
    assert.equal(await readFile(settingsPath, 'utf8'), '// hand-written settings\n');
    assert.ok(
      (await readFile(reportPath, 'utf8')).includes('kept (exists - use --force to overwrite)'),
    );
  });

  it('replaces an existing launch.config.ts with --force', async function replaceExistingSettings() {
    await writeFile(settingsPath, '// hand-written settings\n', 'utf8');

    await runMigrateCommand({
      ui: createQuietUi(false),
      migratedTool: 'eas',
      projectFolder,
      migrationTarget: { outFolder: null, dryRun: false, force: true },
    });

    assert.ok((await readFile(settingsPath, 'utf8')).includes('com.acme.demo'));
  });

  it('points projectPath back at the app when --out names another folder', async function migrateToOtherFolder() {
    const outFolder = join(workFolder, 'launch');

    await runMigrateCommand({
      ui: createQuietUi(false),
      migratedTool: 'eas',
      projectFolder,
      migrationTarget: { outFolder, dryRun: false, force: false },
    });

    const settingsCode = await readFile(join(outFolder, 'launch.config.ts'), 'utf8');

    assert.ok(settingsCode.includes('../app'));
    assert.equal(existsSync(join(outFolder, 'migration-report.md')), true);
  });
});
