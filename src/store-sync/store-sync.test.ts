import assert from 'node:assert/strict';
import test from 'node:test';

import type { ManualBlocker } from '#src/preflight/manual-blockers';
import type { StoreChange, SurfacePlan } from '#src/store-sync/store-surface';
import { applyPlansUntilFailure, approveLaunchPlan } from '#src/store-sync/store-sync';

const newVersion: StoreChange = { field: 'appStoreVersion', live: null, planned: '1.3.0' };

const newPrice: StoreChange = { field: 'price', live: '1.99', planned: '2.99' };

const lockedBlocker: ManualBlocker = {
  code: 'LOCKED',
  store: 'apple',
  label: 'Locked',
  detail: 'It is in review.',
  url: 'https://appstoreconnect.apple.com/apps',
  source: 'https://developer.apple.com',
};

function createSurfacePlan(
  surface: string,
  changes: StoreChange[],
  manualBlockers: ManualBlocker[] = [],
): SurfacePlan {
  return { surface, store: 'apple', changes, manualBlockers, async applyChanges() {} };
}

function pickAreaNames(surfacePlans: readonly SurfacePlan[]): string[] {
  return surfacePlans.map(function pickAreaName(surfacePlan) {
    return surfacePlan.surface;
  });
}

test('an area that waits for review does not stop the other areas', async function skipLockedArea(): Promise<void> {
  const approvedPlans = await approveLaunchPlan(
    [
      createSurfacePlan('storeListing', [newPrice], [{ ...lockedBlocker, leavesOut: 'area' }]),
      createSurfacePlan('app price', [newPrice]),
    ],
    { yes: true },
  );

  assert.deepEqual(pickAreaNames(approvedPlans), ['app price']);
});

test('a locked item does not stop the other changes of its area', async function skipLockedItem(): Promise<void> {
  const approvedPlans = await approveLaunchPlan(
    [createSurfacePlan('in-app events', [newPrice], [{ ...lockedBlocker, leavesOut: 'item' }])],
    { yes: true },
  );

  assert.deepEqual(pickAreaNames(approvedPlans), ['in-app events']);
});

test('another open version stops every change', async function refuseWrongVersion(): Promise<void> {
  await assert.rejects(
    approveLaunchPlan(
      [
        createSurfacePlan('storeListing', [newPrice], [lockedBlocker]),
        createSurfacePlan('app price', [newPrice]),
      ],
      { yes: true },
    ),
    { message: 'Resolve the manual blockers first: storeListing.' },
  );
});

test('a sync whose every changed area is locked fails instead of looking done', async function refuseOnlyLockedAreas(): Promise<void> {
  await assert.rejects(
    approveLaunchPlan(
      [createSurfacePlan('storeListing', [newPrice], [{ ...lockedBlocker, leavesOut: 'area' }])],
      { yes: true },
    ),
    { message: 'Resolve the manual blockers first: storeListing.' },
  );
});

test('a failed area stops the sync, so the areas after it stay unchanged', async function stopAtFailure(): Promise<void> {
  const changedAreas: string[] = [];
  const failure = new Error('Apple is down.');

  const progress = await applyPlansUntilFailure([
    {
      ...createSurfacePlan('storeListing', [newPrice]),
      async applyChanges() {
        changedAreas.push('storeListing');
      },
    },
    {
      ...createSurfacePlan('app price', [newPrice]),
      async applyChanges() {
        throw failure;
      },
    },
    {
      ...createSurfacePlan('testers', [newPrice]),
      async applyChanges() {
        changedAreas.push('testers');
      },
    },
  ]);

  assert.equal(progress.failure?.error, failure);
  assert.deepEqual(changedAreas, ['storeListing']);
});

test('a new version counts once, however many areas need it', async function countNewVersionOnce(): Promise<void> {
  const questions: string[] = [];

  await approveLaunchPlan(
    [
      createSurfacePlan('submissionDetails', [newVersion]),
      createSurfacePlan('storeListing', [newVersion, newPrice]),
      createSurfacePlan('screenshots', [newVersion]),
    ],
    {
      yes: false,
      confirmation: {
        async confirm(question) {
          questions.push(question);

          return true;
        },
      },
    },
  );

  assert.deepEqual(questions, ['Apply 2 store changes?']);
});
