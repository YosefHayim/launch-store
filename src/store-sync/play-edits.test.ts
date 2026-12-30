// Google Play allows one open edit per user and refuses the older one once a new one opens.
// @see https://developers.google.com/android-publisher/edits

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { setImmediate } from 'node:timers/promises';

import { DEMO_ANDROID_APP, DEMO_IOS_APP } from '#src/settings/demo-app.fake';
import type { LaunchSettings } from '#src/settings/launch-settings';
import { createFakeStoreAccess } from '#src/store-sync/store-access.fake';
import { planStoreAdoption } from '#src/store-sync/store-adoption';
import {
  planSnapshotRestore,
  saveStoreSnapshot,
  type SnapshotStores,
} from '#src/store-sync/store-snapshots';
import type { StoreAccess, StoreName, StoreSurface } from '#src/store-sync/store-surface';
import { applyPlansUntilFailure, planLaunch } from '#src/store-sync/store-sync';

/** A Google Play account that refuses an edit once a newer one is open. */
function createOneEditPlay() {
  let newestEditNumber = 0;
  const publishedEditIds: string[] = [];

  async function useEdit({ editId }: { editId: string }): Promise<void> {
    if (editId != `edit-${newestEditNumber}`) {
      throw new Error(`Google Play closed ${editId}, because a newer edit is open.`);
    }
  }

  const editCalls = {
    async insert() {
      newestEditNumber += 1;

      return { data: { id: `edit-${newestEditNumber}` } };
    },
    validate: useEdit,
    async commit(editCommit: { editId: string }) {
      await useEdit(editCommit);
      publishedEditIds.push(editCommit.editId);
    },
  };

  const storeAccess = createFakeStoreAccess({
    playStoreListingClient: {
      edits: {
        ...editCalls,
        listings: {
          async list(editLookup) {
            await useEdit(editLookup);

            return { data: { listings: [] } };
          },
          update: useEdit,
        },
      },
    },
    playStoreImagesClient: {
      edits: {
        ...editCalls,
        images: {
          async list(imageListLookup) {
            await useEdit(imageListLookup);

            return { data: { images: [{ id: 'old-icon', sha256: 'old' }] } };
          },
          deleteall: useEdit,
          upload: useEdit,
        },
      },
    },
    playTestersClient: {
      edits: {
        ...editCalls,
        testers: {
          async get(testersLookup) {
            await useEdit(testersLookup);

            return { data: { googleGroups: [] } };
          },
          update: useEdit,
        },
      },
    },
    playCountriesClient: {
      edits: {
        ...editCalls,
        countryavailability: {
          async get(countriesLookup) {
            await useEdit(countriesLookup);

            return { data: { countries: [{ countryCode: 'US' }] } };
          },
        },
      },
    },
  });

  return { editCalls, useEdit, storeAccess, publishedEditIds };
}

describe('one open Google Play edit', function describeOneOpenEdit() {
  let projectPath: string;
  let settings: LaunchSettings;

  beforeEach(async function createProject() {
    projectPath = await mkdtemp(join(tmpdir(), 'launch-play-edits-'));
    settings = {
      name: 'Demo',
      projectPath,
      ios: DEMO_IOS_APP,
      android: {
        ...DEMO_ANDROID_APP,
        listing: { 'en-US': { title: 'Demo' } },
        images: { 'en-US': { icon: [] } },
        testers: { internal: ['testers@demo.test'] },
        countries: ['US'],
      },
    };
  });

  afterEach(async function deleteProject() {
    await rm(projectPath, { recursive: true, force: true });
  });

  /** Two areas that each read their live settings in an edit of their own. */
  function createStoresWithTwoPlayAreas(): SnapshotStores {
    const play = createOneEditPlay();

    async function readInOwnEdit(): Promise<void> {
      const openedEdit = await play.editCalls.insert();

      await setImmediate();
      await play.useEdit({ editId: openedEdit.data.id });
    }

    function createPlayArea(name: string): StoreSurface {
      return {
        name,
        store: 'google',
        async planChanges() {
          await readInOwnEdit();

          return {
            surface: name,
            store: 'google',
            changes: [{ field: name, live: null, planned: 'new' }],
            manualBlockers: [],
            async applyChanges() {},
          };
        },
        async captureLiveSettings() {
          await readInOwnEdit();

          return { android: { countries: ['US'] } };
        },
      };
    }

    return {
      storeAccess: play.storeAccess,
      surfaces: [createPlayArea('storeListing'), createPlayArea('testers')],
    };
  }

  it('a plan reads the listing, images, testers and countries without two open edits', async function planAllPlayAreas() {
    const { storeAccess } = createOneEditPlay();

    const surfacePlans = await planLaunch(settings, { storeAccess });
    const areaNames = surfacePlans.map(function pickAreaName(surfacePlan) {
      return surfacePlan.surface;
    });

    assert.deepEqual(areaNames, ['storeListing', 'storeImages', 'testers', 'countries']);
  });

  it('a sync publishes each Google Play area before it opens the next edit', async function applyAllPlayAreas() {
    const { storeAccess, publishedEditIds } = createOneEditPlay();
    const surfacePlans = await planLaunch(settings, { storeAccess });
    const changedPlans = surfacePlans.filter(function hasChanges(surfacePlan) {
      return surfacePlan.changes.length > 0;
    });

    const progress = await applyPlansUntilFailure(changedPlans);

    assert.equal(progress.failure, null);
    assert.deepEqual(publishedEditIds, ['edit-5', 'edit-6', 'edit-7']);
  });

  it('a snapshot and its restore never have two Google Play edits open', async function saveAndRestore() {
    const snapshotStores = createStoresWithTwoPlayAreas();
    const approvedPlans = await planLaunch(settings, snapshotStores);

    const snapshot = await saveStoreSnapshot({ settings, approvedPlans, snapshotStores });
    const restorePlan = await planSnapshotRestore(settings, snapshot.id, snapshotStores);

    assert.equal(snapshot.capturedSurfaces.length, 2);
    assert.equal(restorePlan.surfacePlans.length, 2);
  });

  it('adopt never has two Google Play edits open', async function adoptTwoPlayAreas() {
    const { adoptedSettings } = await planStoreAdoption(settings, createStoresWithTwoPlayAreas());

    assert.deepEqual(adoptedSettings.android?.countries, ['US']);
  });

  it('Apple areas are still read at the same time', async function planAppleTogether() {
    const readingSteps: string[] = [];
    const storeAccess: StoreAccess = createFakeStoreAccess();

    function createSlowArea(name: string, store: StoreName): StoreSurface {
      return {
        name,
        store,
        async planChanges() {
          readingSteps.push(`${name} starts`);
          await setImmediate();
          readingSteps.push(`${name} ends`);

          return null;
        },
      };
    }

    await planLaunch(settings, {
      storeAccess,
      surfaces: [createSlowArea('listing', 'apple'), createSlowArea('prices', 'apple')],
    });

    assert.deepEqual(readingSteps, [
      'listing starts',
      'prices starts',
      'listing ends',
      'prices ends',
    ]);
  });
});
