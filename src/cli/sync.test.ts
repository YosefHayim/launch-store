import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it, mock, type Mock } from 'node:test';

import type { LaunchSettings } from '#src/settings/launch-settings';
import { createFakeStoreAccess } from '#src/store-sync/store-access.fake';
import type { StoreSurface, SurfacePlan } from '#src/store-sync/store-surface';
import { parseDocument, requireFields } from '#src/unknown-fields';
import { runSyncCommand } from '#src/cli/sync';
import type { CliUi } from '#src/cli/ui';

const storeAccess = createFakeStoreAccess();

function createQuietUi(confirmAnswer: boolean): CliUi {
  return {
    intro() {},
    outro() {},
    step() {},
    warn() {},
    error() {},
    note() {},
    async askQuestion() {
      throw new Error('This command must not ask questions.');
    },
    async password() {
      throw new Error('This command must not ask for a password.');
    },
    async select() {
      throw new Error('This command must not ask the user to pick.');
    },
    async confirm() {
      return confirmAnswer;
    },
  };
}

describe('runSyncCommand', function describeSyncCommand() {
  let settings: LaunchSettings;
  let applyNotes: Mock<SurfacePlan['applyChanges']>;
  let notesSurface: StoreSurface;
  let agentMessages: string[];

  beforeEach(async function createProject() {
    settings = { name: 'Demo', projectPath: await mkdtemp(join(tmpdir(), 'launch-sync-')) };
    applyNotes = mock.fn(async function applyNewNotes() {});
    notesSurface = {
      name: 'notes',
      store: 'apple',
      async planChanges() {
        return {
          surface: 'notes',
          store: 'apple',
          changes: [{ field: 'notes', live: 'Old notes.', planned: 'New notes.' }],
          manualBlockers: [],
          applyChanges: applyNotes,
        };
      },
    };
    agentMessages = [];
  });

  afterEach(async function deleteProject() {
    mock.reset();
    await rm(settings.projectPath, { recursive: true, force: true });
  });

  function pickAgentReport(): Record<string, unknown> {
    return requireFields(parseDocument(agentMessages[0] ?? '', 'sync json'), 'sync json');
  }

  function recordAgentMessage(message: string): void {
    agentMessages.push(message);
  }

  it('plan --json reports the changes without applying them', async function reportPlanOnly() {
    await runSyncCommand({
      ui: createQuietUi(true),
      out: recordAgentMessage,
      command: 'plan',
      yes: false,
      isAgentReportRequested: true,
      settings,
      dependencies: { storeAccess, surfaces: [notesSurface] },
    });

    const planReport = pickAgentReport();

    assert.equal(planReport['schemaVersion'], 1);
    assert.equal(planReport['command'], 'plan');
    assert.deepEqual(planReport['surfacePlans'], [
      {
        surface: 'notes',
        store: 'apple',
        changes: [{ field: 'notes', live: 'Old notes.', planned: 'New notes.' }],
        manualBlockers: [],
      },
    ]);
    assert.equal(applyNotes.mock.callCount(), 0);
  });

  it('sync stops with Cancelled. when the change is declined', async function declineSync() {
    await assert.rejects(
      function runDeclinedSync() {
        return runSyncCommand({
          ui: createQuietUi(false),
          command: 'sync',
          yes: false,
          settings,
          dependencies: { storeAccess, surfaces: [notesSurface] },
        });
      },
      { message: 'Cancelled.' },
    );
    assert.equal(applyNotes.mock.callCount(), 0);
  });

  it('sync --yes saves a snapshot, applies the changes, and reports both', async function applySync() {
    await runSyncCommand({
      ui: createQuietUi(false),
      out: recordAgentMessage,
      command: 'sync',
      yes: true,
      isAgentReportRequested: true,
      settings,
      dependencies: { storeAccess, surfaces: [notesSurface] },
    });

    const syncReport = pickAgentReport();
    const snapshot = requireFields(syncReport['snapshot'], 'snapshot');

    assert.equal(syncReport['command'], 'sync');
    assert.ok(Array.isArray(syncReport['applied']));
    assert.equal(syncReport['applied'].length, 1);
    assert.deepEqual(snapshot['uncapturedSurfaces'], [{ store: 'apple', surface: 'notes' }]);
    assert.equal(applyNotes.mock.callCount(), 1);
  });
});
