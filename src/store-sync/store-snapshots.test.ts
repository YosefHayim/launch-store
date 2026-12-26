import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { createFakeStoreAccess } from '#src/store-sync/store-access.fake';
import {
  createFakeListingStore,
  createListingSettings,
  type FakeListingStore,
  uncapturedSurface,
} from '#src/store-sync/store-snapshots.fake';
import {
  listStoreSnapshots,
  planSnapshotRestore,
  saveStoreSnapshot,
  type SnapshotStores,
} from '#src/store-sync/store-snapshots';
import { planLaunch } from '#src/store-sync/store-sync';
import { parseDocument } from '#src/unknown-fields';

const SNAPSHOT_TIME = new Date('2026-12-07T10:55:31.751Z');

const SNAPSHOT_ID = '2026-12-07T10-55-31-751Z';

describe('store snapshots', function describeStoreSnapshots() {
  let projectPath: string;
  let fakeListingStore: FakeListingStore;
  let snapshotStores: SnapshotStores;

  beforeEach(async function createProject() {
    projectPath = await mkdtemp(join(tmpdir(), 'launch-snapshots-'));
    fakeListingStore = createFakeListingStore({ 'en-US': 'Old Name' });
    snapshotStores = {
      storeAccess: createFakeStoreAccess(),
      surfaces: [fakeListingStore.surface, uncapturedSurface],
    };
  });

  afterEach(async function deleteProject() {
    mock.reset();
    await rm(projectPath, { recursive: true, force: true });
  });

  it('saves the live state of the surfaces about to change', async function saveSnapshot() {
    const settings = createListingSettings(projectPath, 'New Name');
    const surfacePlans = await planLaunch(settings, snapshotStores);

    const snapshot = await saveStoreSnapshot({
      settings,
      approvedPlans: surfacePlans,
      snapshotStores,
      createdAt: SNAPSHOT_TIME,
    });
    const snapshotFile = await readFile(
      join(projectPath, '.launch', 'snapshots', `${SNAPSHOT_ID}.json`),
      'utf8',
    );

    assert.deepEqual(snapshot, {
      id: SNAPSHOT_ID,
      createdAt: SNAPSHOT_TIME.toISOString(),
      capturedSurfaces: [{ store: 'apple', surface: 'storeListing' }],
      uncapturedSurfaces: [{ store: 'apple', surface: 'testers' }],
    });
    assert.deepEqual(parseDocument(snapshotFile, 'snapshot file'), {
      ...snapshot,
      capturedSettings: { ios: { listing: { 'en-US': { appInfo: { name: 'Old Name' } } } } },
    });
  });

  it('skips the surfaces that are not changing', async function saveChangingOnly() {
    const settings = createListingSettings(projectPath, 'Old Name');
    const surfacePlans = await planLaunch(settings, {
      storeAccess: snapshotStores.storeAccess,
      surfaces: [uncapturedSurface],
    });

    const snapshot = await saveStoreSnapshot({
      settings,
      approvedPlans: surfacePlans,
      snapshotStores,
      createdAt: SNAPSHOT_TIME,
    });

    assert.deepEqual(snapshot.capturedSurfaces, []);
    assert.equal(fakeListingStore.captureLiveSettings.mock.callCount(), 0);
  });

  it('refuses to replace a snapshot saved in the same millisecond', async function saveTwice() {
    const settings = createListingSettings(projectPath, 'New Name');
    const surfacePlans = await planLaunch(settings, snapshotStores);

    await saveStoreSnapshot({
      settings,
      approvedPlans: surfacePlans,
      snapshotStores,
      createdAt: SNAPSHOT_TIME,
    });

    await assert.rejects(
      function saveSameMillisecond() {
        return saveStoreSnapshot({
          settings,
          approvedPlans: surfacePlans,
          snapshotStores,
          createdAt: SNAPSHOT_TIME,
        });
      },
      { code: 'EEXIST' },
    );
  });

  it('lists nothing when sync never saved a snapshot', async function listWithoutFolder() {
    assert.deepEqual(await listStoreSnapshots(projectPath), []);
  });

  it('lists saved snapshots oldest first', async function listOldestFirst() {
    const settings = createListingSettings(projectPath, 'New Name');
    const surfacePlans = await planLaunch(settings, snapshotStores);
    const laterTime = new Date('2026-12-08T09:00:00.000Z');

    await saveStoreSnapshot({
      settings,
      approvedPlans: surfacePlans,
      snapshotStores,
      createdAt: laterTime,
    });
    await saveStoreSnapshot({
      settings,
      approvedPlans: surfacePlans,
      snapshotStores,
      createdAt: SNAPSHOT_TIME,
    });

    const snapshots = await listStoreSnapshots(projectPath);
    const snapshotIds = snapshots.map(function pickSnapshotId(snapshot) {
      return snapshot.id;
    });

    assert.deepEqual(snapshotIds, [SNAPSHOT_ID, '2026-12-08T09-00-00-000Z']);
  });

  it('leaves other files in the snapshots folder out of the list', async function skipOtherFiles() {
    const settings = createListingSettings(projectPath, 'New Name');
    const surfacePlans = await planLaunch(settings, snapshotStores);

    await saveStoreSnapshot({
      settings,
      approvedPlans: surfacePlans,
      snapshotStores,
      createdAt: SNAPSHOT_TIME,
    });
    await writeFile(join(projectPath, '.launch', 'snapshots', 'my-notes.json'), '{}');

    const snapshots = await listStoreSnapshots(projectPath);

    assert.equal(snapshots.length, 1);
    assert.equal(snapshots[0]?.id, SNAPSHOT_ID);
  });

  it('refuses an ID that is not a snapshot ID', async function rejectPathId() {
    const settings = createListingSettings(projectPath, 'New Name');

    await assert.rejects(
      function restorePathId() {
        return planSnapshotRestore(settings, '../launch.config', snapshotStores);
      },
      { message: '../launch.config is not a snapshot ID. List them with launch snapshot list.' },
    );
  });

  it('plans the saved state back and lists what launch cannot undo', async function planRestore() {
    const settings = createListingSettings(projectPath, 'New Name');
    const surfacePlans = await planLaunch(settings, snapshotStores);

    await saveStoreSnapshot({
      settings,
      approvedPlans: surfacePlans,
      snapshotStores,
      createdAt: SNAPSHOT_TIME,
    });
    await surfacePlans[0]?.applyChanges();
    fakeListingStore.liveNames['he'] = 'דמו';

    const restorePlan = await planSnapshotRestore(settings, SNAPSHOT_ID, snapshotStores);
    const plannedChanges = restorePlan.surfacePlans.map(function pickChanges(surfacePlan) {
      return surfacePlan.changes;
    });

    assert.deepEqual(plannedChanges, [
      [{ field: 'en-US name', live: 'New Name', planned: 'Old Name' }],
    ]);
    assert.deepEqual(restorePlan.manualSteps, [
      'Restore apple testers by hand: launch does not save it in snapshots.',
      'ios.listing.he did not exist at the snapshot. launch never deletes or clears store items; remove it in the store console.',
    ]);
  });
});
