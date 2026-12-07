// A/B tests of the App Store product page (Apple calls them product page optimization
// experiments) that launch keeps in line with ios.experiments in launch.config.ts. Each test
// is keyed by its name and each treatment by its name. launch creates a missing test with its
// treatments, sets the share of traffic and each treatment's app icon while the test can still
// change, and starts a test once App Review accepts it. launch never deletes a test or a
// treatment, and treatment screenshots and the review submission stay in App Store Connect.

import {
  APPLE_API_V2,
  pickAttribute,
  pickCreatedResource,
  pickNextPageUrl,
  pickResources,
  type AppleReleaseClient,
  type AppleResource,
} from '#src/apple/client';
import type { ManualBlocker } from '#src/preflight/manual-blockers';
import type { LaunchSettings } from '#src/settings/launch-settings';
import type {
  CapturedStoreSettings,
  StoreAccess,
  StoreChange,
  StoreSurface,
  SurfacePlan,
} from '#src/store-sync/store-surface';
import { requireFields, requireKnownFields, requireString } from '#src/unknown-fields';

const APPLE_EXPERIMENTS_LABEL = 'ios.experiments';

const EXPERIMENT_FIELDS = ['trafficProportion', 'started', 'treatments'] as const;

const TREATMENT_FIELDS = ['appIconName'] as const;

/** launch.config.ts ios settings describe the iOS app, so launch only reads and writes iOS tests. */
const IOS_PLATFORM = 'IOS';

/**
 * The test states in which the traffic share and the treatments can still change.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/appstoreversionexperimentv2
 */
const EDITABLE_EXPERIMENT_STATES = ['PREPARE_FOR_SUBMISSION', 'READY_FOR_REVIEW', 'REJECTED'];

/** The test states in which App Review is done and the test can start. */
const STARTABLE_EXPERIMENT_STATES = ['ACCEPTED', 'APPROVED'];

const EXPERIMENTS_DOC_URL =
  'https://developer.apple.com/documentation/appstoreconnectapi/patch-v2-appstoreversionexperiments-_id_';

/** One treatment: a different version of the product page, with an optional alternate app icon. */
export interface AppleExperimentTreatment {
  appIconName?: string;
}

/** Each treatment keyed by its name. */
export type AppleExperimentTreatments = Record<string, AppleExperimentTreatment>;

export interface AppleExperiment {
  /** The percent of App Store visitors who see a treatment instead of the original page. */
  trafficProportion: number;
  /** true starts the test once App Review accepts it. */
  started?: boolean;
  treatments: AppleExperimentTreatments;
}

/** Each product page test keyed by its name. */
export type AppleExperiments = Record<string, AppleExperiment>;

/** What App Store Connect has now for one test: the test and its treatments by name. */
interface LiveExperiment {
  experiment: AppleResource;
  treatments: Map<string, AppleResource>;
}

/** One test to create or update, with what App Store Connect has now. */
interface ExperimentWrite {
  experimentName: string;
  plannedExperiment: AppleExperiment;
  liveExperiment: LiveExperiment | null;
  isStarting: boolean;
}

export function parseAppleExperiments(candidate: unknown): AppleExperiments | null {
  const isMissing = candidate == null;

  if (isMissing) {
    return null;
  }

  const fields = requireFields(candidate, APPLE_EXPERIMENTS_LABEL);
  const experiments: AppleExperiments = {};

  for (const [experimentName, experimentCandidate] of Object.entries(fields)) {
    experiments[experimentName] = parseExperiment(
      experimentCandidate,
      `${APPLE_EXPERIMENTS_LABEL}.${experimentName}`,
    );
  }

  return experiments;
}

function parseExperiment(candidate: unknown, label: string): AppleExperiment {
  const fields = requireKnownFields(candidate, EXPERIMENT_FIELDS, label);
  const trafficProportion = fields['trafficProportion'];
  const isPercent =
    typeof trafficProportion == 'number' &&
    Number.isInteger(trafficProportion) &&
    trafficProportion >= 1 &&
    trafficProportion <= 100;

  if (!isPercent) {
    throw new Error(`${label}.trafficProportion must be a whole number from 1 to 100.`);
  }

  const experiment: AppleExperiment = {
    trafficProportion,
    treatments: parseTreatments(fields['treatments'], `${label}.treatments`),
  };
  const plannedStarted = fields['started'];
  const hasStarted = plannedStarted != null;

  if (hasStarted) {
    const isBoolean = typeof plannedStarted == 'boolean';

    if (!isBoolean) {
      throw new Error(`${label}.started must be true or false.`);
    }

    experiment.started = plannedStarted;
  }

  return experiment;
}

function parseTreatments(candidate: unknown, label: string): AppleExperimentTreatments {
  const fields = requireFields(candidate, label);
  const treatments: AppleExperimentTreatments = {};

  for (const [treatmentName, treatmentCandidate] of Object.entries(fields)) {
    const treatmentLabel = `${label}.${treatmentName}`;
    const treatmentFields = requireKnownFields(
      treatmentCandidate,
      TREATMENT_FIELDS,
      treatmentLabel,
    );
    const treatment: AppleExperimentTreatment = {};
    const hasAppIconName = treatmentFields['appIconName'] != null;

    if (hasAppIconName) {
      treatment.appIconName = requireString(
        treatmentFields,
        'appIconName',
        `${treatmentLabel}.appIconName`,
      );
    }

    treatments[treatmentName] = treatment;
  }

  const hasNoTreatments = Object.keys(treatments).length == 0;

  if (hasNoTreatments) {
    throw new Error(`${label} must have at least one treatment.`);
  }

  return treatments;
}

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
  const app = await client.findApp(iosApp.bundleId);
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

    const testChanges = listTestChanges(experimentName, plannedExperiment, liveExperiment);
    const liveStatus = pickAttribute(liveExperiment?.experiment, 'state');
    const hasTestChanges = testChanges.length > 0;
    const isLockedExperiment =
      hasLiveExperiment &&
      hasTestChanges &&
      !EDITABLE_EXPERIMENT_STATES.some(function isLiveState(editableStatus) {
        return editableStatus == liveStatus;
      });

    if (isLockedExperiment) {
      throw new Error(
        `The product page test "${experimentName}" can no longer change; it is ${String(liveStatus)}. Create a new test with another name, then run sync again.`,
      );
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

    changes.push(...testChanges);
    experimentWrites.push({
      experimentName,
      plannedExperiment,
      liveExperiment,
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
  const hasNoIosApp = iosApp == null;

  if (hasNoIosApp) {
    throw new Error('launch.config.ts has no ios app, so there are no product page tests to save.');
  }

  const client = await storeAccess.getAppleClient();
  const app = await client.findApp(iosApp.bundleId);
  const liveExperimentResources = await listIosExperiments(client, app.id);
  const experiments: AppleExperiments = {};

  for (const [experimentName, liveExperimentResource] of liveExperimentResources) {
    // biome-ignore lint/performance/noAwaitInLoops: one test at a time keeps a failure easy to trace.
    const liveTreatments = await listTreatments(client, liveExperimentResource.id);
    const treatments: AppleExperimentTreatments = {};

    for (const [treatmentName, liveTreatment] of liveTreatments) {
      const treatment: AppleExperimentTreatment = {};
      const appIconName = pickAttribute(liveTreatment, 'appIconName');
      const hasAppIconName = appIconName != null;

      if (hasAppIconName) {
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
  };
}

/** The traffic share and treatment changes, which change only before review. */
function listTestChanges(
  experimentName: string,
  plannedExperiment: AppleExperiment,
  liveExperiment: LiveExperiment | null,
): StoreChange[] {
  const changes: StoreChange[] = [];
  const planned = String(plannedExperiment.trafficProportion);
  const liveTrafficProportion = liveExperiment?.experiment.attributes?.['trafficProportion'];
  let live: string | null = null;
  const hasLiveTrafficProportion = typeof liveTrafficProportion == 'number';

  if (hasLiveTrafficProportion) {
    live = String(liveTrafficProportion);
  }

  const isTrafficChanged = planned != live;

  if (isTrafficChanged) {
    changes.push({ field: `${experimentName}.trafficProportion`, live, planned });
  }

  for (const [treatmentName, plannedTreatment] of Object.entries(plannedExperiment.treatments)) {
    const treatmentField = `${experimentName}.treatments.${treatmentName}`;
    const liveTreatment = liveExperiment?.treatments.get(treatmentName) ?? null;
    const isNewTreatment = liveTreatment == null;

    if (isNewTreatment) {
      changes.push({ field: treatmentField, live: null, planned: treatmentName });
    }

    const plannedAppIconName = plannedTreatment.appIconName ?? null;
    const liveAppIconName = pickAttribute(liveTreatment, 'appIconName');
    // A field left out of the settings file keeps its store value.
    const isAppIconChanged = plannedAppIconName != null && plannedAppIconName != liveAppIconName;

    if (isAppIconChanged) {
      changes.push({
        field: `${treatmentField}.appIconName`,
        live: liveAppIconName,
        planned: plannedAppIconName,
      });
    }
  }

  return changes;
}

/**
 * Every iOS product page test of the app, keyed by name.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-appstoreversionexperimentsv2
 */
async function listIosExperiments(
  client: AppleReleaseClient,
  appId: string,
): Promise<Map<string, AppleResource>> {
  const liveExperiments = new Map<string, AppleResource>();
  let pageUrl: string | null = `/apps/${appId}/appStoreVersionExperimentsV2?limit=200`;

  while (pageUrl != null) {
    // biome-ignore lint/performance/noAwaitInLoops: each page of results names the next one.
    const pageDocument = await client.request('GET', pageUrl);

    for (const liveExperiment of pickResources(pageDocument)) {
      const experimentName = pickAttribute(liveExperiment, 'name');
      const isIosExperiment =
        experimentName != null && pickAttribute(liveExperiment, 'platform') == IOS_PLATFORM;

      if (isIosExperiment) {
        liveExperiments.set(experimentName, liveExperiment);
      }
    }

    pageUrl = pickNextPageUrl(pageDocument);
  }

  return liveExperiments;
}

/**
 * The treatments of one test, keyed by name.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v2-appstoreversionexperiments-_id_-appstoreversionexperimenttreatments
 */
async function listTreatments(
  client: AppleReleaseClient,
  experimentId: string,
): Promise<Map<string, AppleResource>> {
  const treatmentsDocument = await client.request(
    'GET',
    `${APPLE_API_V2}/appStoreVersionExperiments/${experimentId}/appStoreVersionExperimentTreatments?limit=200`,
  );
  const liveTreatments = new Map<string, AppleResource>();

  for (const liveTreatment of pickResources(treatmentsDocument)) {
    const treatmentName = pickAttribute(liveTreatment, 'name');
    const hasTreatmentName = treatmentName != null;

    if (hasTreatmentName) {
      liveTreatments.set(treatmentName, liveTreatment);
    }
  }

  return liveTreatments;
}

/**
 * Creates a missing test, updates a changed one, and starts an accepted one.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v2-appstoreversionexperiments-_id_
 */
async function saveExperiment(
  client: AppleReleaseClient,
  appId: string,
  experimentWrite: ExperimentWrite,
): Promise<void> {
  const { experimentName, plannedExperiment, liveExperiment } = experimentWrite;
  const hasNoLiveExperiment = liveExperiment == null;

  if (hasNoLiveExperiment) {
    const experimentId = await createExperiment(client, appId, experimentName, plannedExperiment);

    await saveTreatments(client, experimentId, plannedExperiment.treatments, new Map());

    return;
  }

  const experimentId = liveExperiment.experiment.id;
  const isTrafficChanged =
    liveExperiment.experiment.attributes?.['trafficProportion'] !=
    plannedExperiment.trafficProportion;

  if (isTrafficChanged) {
    await patchExperiment(client, experimentId, {
      trafficProportion: plannedExperiment.trafficProportion,
    });
  }

  await saveTreatments(
    client,
    experimentId,
    plannedExperiment.treatments,
    liveExperiment.treatments,
  );

  if (experimentWrite.isStarting) {
    await patchExperiment(client, experimentId, { started: true });
  }
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v2-appstoreversionexperiments-_id_ */
async function patchExperiment(
  client: AppleReleaseClient,
  experimentId: string,
  changedAttributes: { trafficProportion?: number; started?: boolean },
): Promise<void> {
  await client.request('PATCH', `${APPLE_API_V2}/appStoreVersionExperiments/${experimentId}`, {
    data: { type: 'appStoreVersionExperiments', id: experimentId, attributes: changedAttributes },
  });
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/post-v2-appstoreversionexperiments */
async function createExperiment(
  client: AppleReleaseClient,
  appId: string,
  experimentName: string,
  plannedExperiment: AppleExperiment,
): Promise<string> {
  const createdDocument = await client.request(
    'POST',
    `${APPLE_API_V2}/appStoreVersionExperiments`,
    {
      data: {
        type: 'appStoreVersionExperiments',
        attributes: {
          name: experimentName,
          platform: IOS_PLATFORM,
          trafficProportion: plannedExperiment.trafficProportion,
        },
        relationships: { app: { data: { type: 'apps', id: appId } } },
      },
    },
  );

  return pickCreatedResource(createdDocument).id;
}

/**
 * Creates each missing treatment and updates a changed app icon.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-appstoreversionexperimenttreatments
 * @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-appstoreversionexperimenttreatments-_id_
 */
async function saveTreatments(
  client: AppleReleaseClient,
  experimentId: string,
  plannedTreatments: AppleExperimentTreatments,
  liveTreatments: Map<string, AppleResource>,
): Promise<void> {
  for (const [treatmentName, plannedTreatment] of Object.entries(plannedTreatments)) {
    const plannedAppIconName = plannedTreatment.appIconName;
    const liveTreatment = liveTreatments.get(treatmentName) ?? null;
    const hasLiveTreatment = liveTreatment != null;

    if (hasLiveTreatment) {
      const isAppIconChanged =
        plannedAppIconName != null &&
        plannedAppIconName != pickAttribute(liveTreatment, 'appIconName');

      if (isAppIconChanged) {
        // biome-ignore lint/performance/noAwaitInLoops: one treatment at a time keeps a failure easy to trace.
        await client.request('PATCH', `/appStoreVersionExperimentTreatments/${liveTreatment.id}`, {
          data: {
            type: 'appStoreVersionExperimentTreatments',
            id: liveTreatment.id,
            attributes: { appIconName: plannedAppIconName },
          },
        });
      }

      continue;
    }

    const treatmentAttributes: Record<string, string> = { name: treatmentName };
    const hasAppIconName = plannedAppIconName != null;

    if (hasAppIconName) {
      treatmentAttributes['appIconName'] = plannedAppIconName;
    }

    await client.request('POST', '/appStoreVersionExperimentTreatments', {
      data: {
        type: 'appStoreVersionExperimentTreatments',
        attributes: treatmentAttributes,
        relationships: {
          appStoreVersionExperimentV2: {
            data: { type: 'appStoreVersionExperiments', id: experimentId },
          },
        },
      },
    });
  }
}
