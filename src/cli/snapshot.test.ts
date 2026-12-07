import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { createFakeStoreAccess } from '#src/store-sync/store-access.fake';
import { saveStoreSnapshot, type SnapshotStores } from '#src/store-sync/store-snapshots';
import {
  createFakeListingStore,
  createListingSettings,
  type FakeListingStore,
  uncapturedSurface,
} from '#src/store-sync/store-snapshots.fake';
import { planLaunch } from '#src/store-sync/store-sync';
import { parseDocument, requireFields } from '#src/unknown-fields';
import { runSnapshotCommand } from '#src/cli/snapshot';
import type { CliUi } from '#src/cli/ui';

const SNAPSHOT_TIME = new Date('2026-12-07T10:55:31.751Z');

const SNAPSHOT_ID = '2026-12-07T10-55-31-751Z';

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

describe('runSnapshotCommand', function describeSnapshotCommand() {
  let projectPath: string;
  let fakeListingStore: FakeListingStore;
  let snapshotStores: SnapshotStores;
  let agentMessages: string[];

  beforeEach(async function createSyncedProject() {
    projectPath = await mkdtemp(join(tmpdir(), 'launch-snapshot-command-'));
    fakeListingStore = createFakeListingStore({ 'en-US': 'Old Name' });
    snapshotStores = {
      storeAccess: createFakeStoreAccess(),
      surfaces: [fakeListingStore.surface, uncapturedSurface],
    };
    agentMessages = [];

    // Stands in for one launch sync: save the snapshot, then change the store.
    const settings = createListingSettings(projectPath, 'New Name');
    const surfacePlans = await planLaunch(settings, snapshotStores);

    await saveStoreSnapshot(settings, surfacePlans, snapshotStores, SNAPSHOT_TIME);
    await surfacePlans[0]?.applyChanges();
  });

  afterEach(async function deleteProject() {
    mock.reset();
    await rm(projectPath, { recursive: true, force: true });
  });

  function pickAgentReport(): Record<string, unknown> {
    return requireFields(parseDocument(agentMessages[0] ?? '', 'snapshot json'), 'snapshot json');
  }

  function recordAgentMessage(message: string): void {
    agentMessages.push(message);
  }

  it('lists the saved snapshots for agents', async function listSnapshots() {
    await runSnapshotCommand({
      ui: createQuietUi(false),
      out: recordAgentMessage,
      snapshotTask: { action: 'list' },
      yes: false,
      isAgentReportRequested: true,
      settings: createListingSettings(projectPath, 'New Name'),
    });

    assert.deepEqual(pickAgentReport()['snapshots'], [
      {
        id: SNAPSHOT_ID,
        createdAt: SNAPSHOT_TIME.toISOString(),
        capturedSurfaces: [{ store: 'apple', surface: 'storeListing' }],
        uncapturedSurfaces: [{ store: 'apple', surface: 'testers' }],
      },
    ]);
  });

  it('diff shows the restore without changing the store', async function diffSnapshot() {
    await runSnapshotCommand({
      ui: createQuietUi(true),
      out: recordAgentMessage,
      snapshotTask: { action: 'diff', snapshotId: SNAPSHOT_ID },
      yes: true,
      isAgentReportRequested: true,
      settings: createListingSettings(projectPath, 'New Name'),
      dependencies: snapshotStores,
    });

    const diffReport = pickAgentReport();

    assert.deepEqual(diffReport['surfacePlans'], [
      {
        surface: 'storeListing',
        store: 'apple',
        changes: [{ field: 'en-US name', live: 'New Name', planned: 'Old Name' }],
        manualBlockers: [],
      },
    ]);
    assert.deepEqual(diffReport['manualSteps'], [
      'Restore apple testers by hand: launch does not save it in snapshots.',
    ]);
    assert.equal(fakeListingStore.liveNames['en-US'], 'New Name');
  });

  it('restore stops with Cancelled. when the change is declined', async function declineRestore() {
    await assert.rejects(
      function runDeclinedRestore() {
        return runSnapshotCommand({
          ui: createQuietUi(false),
          snapshotTask: { action: 'restore', snapshotId: SNAPSHOT_ID },
          yes: false,
          settings: createListingSettings(projectPath, 'New Name'),
          dependencies: snapshotStores,
        });
      },
      { message: 'Cancelled.' },
    );
    assert.equal(fakeListingStore.liveNames['en-US'], 'New Name');
  });

  it('restore --yes puts the snapshot back and saves an undo snapshot', async function restoreSnapshot() {
    await runSnapshotCommand({
      ui: createQuietUi(false),
      out: recordAgentMessage,
      snapshotTask: { action: 'restore', snapshotId: SNAPSHOT_ID },
      yes: true,
      isAgentReportRequested: true,
      settings: createListingSettings(projectPath, 'New Name'),
      dependencies: snapshotStores,
    });

    const restoreReport = pickAgentReport();
    const undoSnapshot = requireFields(restoreReport['undoSnapshot'], 'undoSnapshot');
    const snapshotFileNames = await readdir(join(projectPath, '.launch', 'snapshots'));

    assert.equal(fakeListingStore.liveNames['en-US'], 'Old Name');
    assert.deepEqual(undoSnapshot['capturedSurfaces'], [
      { store: 'apple', surface: 'storeListing' },
    ]);
    assert.equal(snapshotFileNames.length, 2);
  });
});
