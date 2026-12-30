import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { createFakeStoreAccess } from '#src/store-sync/store-access.fake';
import {
  listStoreSnapshots,
  saveStoreSnapshot,
  type SnapshotStores,
} from '#src/store-sync/store-snapshots';
import {
  createFakeListingStore,
  createListingSettings,
  type FakeListingStore,
  uncapturedSurface,
} from '#src/store-sync/store-snapshots.fake';
import { planLaunch } from '#src/store-sync/store-sync';
import { parseDocument, pickErrorMessage, requireFields } from '#src/unknown-fields';
import { runSnapshotCommand } from '#src/cli/snapshot';
import { createQuietUi, createRecordingUi } from '#src/cli/ui.fake';

const SNAPSHOT_TIME = new Date('2026-12-07T10:55:31.751Z');

const SNAPSHOT_ID = '2026-12-07T10-55-31-751Z';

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

    await saveStoreSnapshot({
      settings,
      approvedPlans: surfacePlans,
      snapshotStores,
      createdAt: SNAPSHOT_TIME,
    });
    await surfacePlans[0]?.applyChanges();
  });

  afterEach(async function deleteProject() {
    mock.reset();
    await rm(projectPath, { recursive: true, force: true });
  });

  function pickAgentReport(): Record<string, unknown> {
    return requireFields(parseDocument(agentMessages[0] ?? '', 'snapshot json'), 'snapshot json');
  }

  function collectAgentMessage(message: string): void {
    agentMessages.push(message);
  }

  it('lists the saved snapshots for agents', async function listSnapshots() {
    await runSnapshotCommand({
      ui: createQuietUi(false),
      out: collectAgentMessage,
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
      out: collectAgentMessage,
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
      out: collectAgentMessage,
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

  it('a restore names the areas it put back and how to undo them', async function describeRestore() {
    const shownLines: string[] = [];

    await runSnapshotCommand({
      ui: createRecordingUi(true, shownLines),
      snapshotTask: { action: 'restore', snapshotId: SNAPSHOT_ID },
      yes: true,
      settings: createListingSettings(projectPath, 'New Name'),
      dependencies: snapshotStores,
    });

    const undoSnapshot = (await listStoreSnapshots(projectPath)).at(-1);

    assert.equal(
      shownLines.at(-1),
      `outro: Restored apple storeListing from ${SNAPSHOT_ID}.\nUndo apple storeListing with launch snapshot restore ${undoSnapshot?.id}.`,
    );
  });

  it('a restore that fails names the snapshot of the state before it', async function failRestore() {
    fakeListingStore.surface.planChanges = async function planFailingRestore() {
      return {
        surface: 'storeListing',
        store: 'apple',
        changes: [{ field: 'en-US name', live: 'New Name', planned: 'Old Name' }],
        manualBlockers: [],
        async applyChanges() {
          throw new Error('Apple is down.');
        },
      };
    };

    let stoppedMessage = '';

    try {
      await runSnapshotCommand({
        ui: createQuietUi(true),
        out: collectAgentMessage,
        snapshotTask: { action: 'restore', snapshotId: SNAPSHOT_ID },
        yes: true,
        isAgentReportRequested: true,
        settings: createListingSettings(projectPath, 'New Name'),
        dependencies: snapshotStores,
      });
    } catch (error) {
      stoppedMessage = pickErrorMessage(error);
    }

    const undoSnapshot = (await listStoreSnapshots(projectPath)).at(-1);

    assert.ok(stoppedMessage.startsWith('Stopped at apple storeListing: Apple is down.'));
    assert.ok(stoppedMessage.includes(`launch snapshot restore ${undoSnapshot?.id}`));
    assert.deepEqual(pickAgentReport()['failed'], {
      store: 'apple',
      surface: 'storeListing',
      message: 'Apple is down.',
    });
    assert.deepEqual(pickAgentReport()['applied'], []);
  });
});
