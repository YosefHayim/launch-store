// A/B tests of the App Store product page (Apple calls them product page optimization
// experiments) that launch keeps in line with ios.experiments in launch.config.ts. Each test
// is keyed by its name and each treatment by its name. launch creates a missing test with its
// treatments, sets the share of traffic and each treatment's app icon while the test can still
// change, and starts a test once App Review accepts it. launch never deletes a test or a
// treatment, and treatment screenshots and the review submission stay in App Store Connect.

import { findApp } from '#src/apple/apps';
import { pickAttribute, type AppleResource } from '#src/apple/connection/documents';
import type { ManualBlocker } from '#src/manual-blocker';
import type { LaunchSettings } from '#src/settings/launch-settings';
import {
  type CapturedStoreSettings,
  joinChangedFields,
  type StoreAccess,
  type StoreChange,
  type StoreSurface,
  type SurfacePlan,
} from '#src/store-sync/store-surface';
import {
  listIosExperiments,
  type LiveExperiment,
  listTreatments,
} from '#src/apple/version-experiments/live-state';
import { type ExperimentWrite, saveExperiment } from '#src/apple/version-experiments/save';
import { findExperimentChanges } from '#src/apple/version-experiments/changes';
import type {
  AppleExperiments,
  AppleExperimentTreatments,
  AppleExperimentTreatment,
} from '#src/apple/version-experiments/settings';

/**
 * The test states in which the traffic share and the treatments can still change.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/appstoreversionexperimentv2
 */
const EDITABLE_EXPERIMENT_STATES = ['PREPARE_FOR_SUBMISSION', 'READY_FOR_REVIEW', 'REJECTED'];

/** The test states in which App Review is done and the test can start. */
const STARTABLE_EXPERIMENT_STATES = ['ACCEPTED', 'APPROVED'];

const EXPERIMENTS_DOC_URL =
  'https://developer.apple.com/documentation/appstoreconnectapi/patch-v2-appstoreversionexperiments-_id_';

export const appleExperimentsSurface: StoreSurface = {
  name: 'product page tests',
  store: 'apple',
  planChanges: planAppleExperiments,
  captureLiveSettings: captureAppleExperiments,
};

async function planAppleExperiments(
  settings: LaunchSettings,
  storeAccess: StoreAccess,
): Promise<SurfacePlan | null> {
  const iosApp = settings.ios;
  const plannedExperiments = iosApp?.experiments;
  const hasNoPlannedExperiments = iosApp == null || plannedExperiments == null;

  if (hasNoPlannedExperiments) {
    return null;
  }

  const client = await storeAccess.getAppleClient();
  const app = await findApp(client, iosApp.bundleId);
  const liveExperimentResources = await listIosExperiments(client, app.id);
  const changes: StoreChange[] = [];
  const manualBlockers: ManualBlocker[] = [];
  const experimentWrites: ExperimentWrite[] = [];

  for (const [experimentName, plannedExperiment] of Object.entries(plannedExperiments)) {
    const liveExperimentResource = liveExperimentResources.get(experimentName) ?? null;
    let liveExperiment: LiveExperiment | null = null;
    const hasLiveExperiment = liveExperimentResource != null;

    if (hasLiveExperiment) {
      liveExperiment = {
        experiment: liveExperimentResource,
        // biome-ignore lint/performance/noAwaitInLoops: one test at a time keeps a failure easy to trace.
        treatments: await listTreatments(client, liveExperimentResource.id),
      };
    }

    const experimentChanges = findExperimentChanges(
      experimentName,
      plannedExperiment,
      liveExperiment,
    );
    const liveStatus = pickAttribute(liveExperiment?.experiment, 'state');
    const hasTestChanges = experimentChanges.changes.length > 0;
    const isLockedExperiment =
      hasLiveExperiment &&
      hasTestChanges &&
      !EDITABLE_EXPERIMENT_STATES.some(function isLiveState(editableStatus) {
        return editableStatus == liveStatus;
      });

    if (isLockedExperiment) {
      const changedFields = joinChangedFields(experimentChanges.changes);

      manualBlockers.push({
        code: 'APPLE_EXPERIMENT_LOCKED',
        store: 'apple',
        label: `The product page test "${experimentName}" is locked`,
        detail: `It can no longer change; it is ${String(liveStatus)}. Create a new test with another name, then run launch sync again. Not sent: ${changedFields}.`,
        url: 'https://appstoreconnect.apple.com/apps',
        source: EXPERIMENTS_DOC_URL,
        leavesOut: 'item',
      });

      continue;
    }

    const isStartWanted =
      plannedExperiment.started == true && !isExperimentStarted(liveExperiment?.experiment);
    const canStart =
      isStartWanted &&
      STARTABLE_EXPERIMENT_STATES.some(function isLiveState(startableStatus) {
        return startableStatus == liveStatus;
      });
    const isWaitingForReview = isStartWanted && !canStart;

    if (isWaitingForReview) {
      manualBlockers.push(createReviewBlocker(experimentName));
    }

    if (canStart) {
      changes.push({ field: `${experimentName}.started`, live: 'false', planned: 'true' });
    }

    const hasNoWrites = !hasTestChanges && !canStart;

    if (hasNoWrites) {
      continue;
    }

    changes.push(...experimentChanges.changes);
    experimentWrites.push({
      experimentName,
      plannedExperiment,
      liveExperiment,
      experimentChanges,
      isStarting: canStart,
    });
  }

  async function applyChanges(): Promise<void> {
    for (const experimentWrite of experimentWrites) {
      // biome-ignore lint/performance/noAwaitInLoops: one test at a time keeps a failure easy to trace.
      await saveExperiment(client, app.id, experimentWrite);
    }
  }

  return {
    surface: appleExperimentsSurface.name,
    store: appleExperimentsSurface.store,
    changes,
    manualBlockers,
    applyChanges,
  };
}

/** Reads every iOS product page test with its treatments, in launch.config.ts shape. */
async function captureAppleExperiments(
  settings: LaunchSettings,
  storeAccess: StoreAccess,
): Promise<CapturedStoreSettings> {
  const iosApp = settings.ios;

  if (iosApp == null) {
    throw new Error('launch.config.ts has no ios app, so there are no product page tests to save.');
  }

  const client = await storeAccess.getAppleClient();
  const app = await findApp(client, iosApp.bundleId);
  const liveExperimentResources = await listIosExperiments(client, app.id);
  const experiments: AppleExperiments = {};

  for (const [experimentName, liveExperimentResource] of liveExperimentResources) {
    // biome-ignore lint/performance/noAwaitInLoops: one test at a time keeps a failure easy to trace.
    const liveTreatments = await listTreatments(client, liveExperimentResource.id);
    const treatments: AppleExperimentTreatments = {};

    for (const [treatmentName, liveTreatment] of liveTreatments) {
      const treatment: AppleExperimentTreatment = {};
      const appIconName = pickAttribute(liveTreatment, 'appIconName');

      if (appIconName != null) {
        treatment.appIconName = appIconName;
      }

      treatments[treatmentName] = treatment;
    }

    const trafficProportion = liveExperimentResource.attributes?.['trafficProportion'];
    const hasTrafficProportion = typeof trafficProportion == 'number';
    const hasTreatments = liveTreatments.size > 0;
    // launch.config.ts needs a traffic share and a treatment; a test without them is left out.
    const isCompleteTest = hasTrafficProportion && hasTreatments;

    if (!isCompleteTest) {
      continue;
    }

    experiments[experimentName] = {
      trafficProportion,
      started: isExperimentStarted(liveExperimentResource),
      treatments,
    };
  }

  return { ios: { experiments } };
}

function isExperimentStarted(liveExperiment: AppleResource | null | undefined): boolean {
  return pickAttribute(liveExperiment, 'startDate') != null;
}

function createReviewBlocker(experimentName: string): ManualBlocker {
  return {
    code: 'APPLE_EXPERIMENT_REVIEW',
    store: 'apple',
    label: `Send the product page test "${experimentName}" for review`,
    detail:
      'Add the treatment screenshots and submit the test in App Store Connect. launch starts it on the next sync once App Review accepts it.',
    url: 'https://appstoreconnect.apple.com/apps',
    source: EXPERIMENTS_DOC_URL,
    leavesOut: 'item',
  };
}
