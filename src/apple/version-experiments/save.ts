import { APPLE_API_V2, type AppleReleaseClient } from '#src/apple/client';
import { pickAttribute, pickCreatedResource, type AppleResource } from '#src/apple/documents';
import type {
  AppleExperiment,
  AppleExperimentTreatments,
} from '#src/apple/version-experiments/settings';
import { type LiveExperiment, IOS_PLATFORM } from '#src/apple/version-experiments/live-state';

/** One test to create or update, with what App Store Connect has now. */
export interface ExperimentWrite {
  experimentName: string;
  plannedExperiment: AppleExperiment;
  liveExperiment: LiveExperiment | null;
  isStarting: boolean;
}

/**
 * Creates a missing test, updates a changed one, and starts an accepted one.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v2-appstoreversionexperiments-_id_
 */
export async function saveExperiment(
  client: AppleReleaseClient,
  appId: string,
  experimentWrite: ExperimentWrite,
): Promise<void> {
  const { experimentName, plannedExperiment, liveExperiment } = experimentWrite;

  if (liveExperiment == null) {
    const experimentId = await createExperiment({
      client,
      appId,
      experimentName,
      plannedExperiment,
    });

    await saveTreatments({
      client,
      experimentId,
      plannedTreatments: plannedExperiment.treatments,
      liveTreatments: new Map(),
    });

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

  await saveTreatments({
    client,
    experimentId,
    plannedTreatments: plannedExperiment.treatments,
    liveTreatments: liveExperiment.treatments,
  });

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

interface CreateExperimentOptions {
  client: AppleReleaseClient;
  appId: string;
  experimentName: string;
  plannedExperiment: AppleExperiment;
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/post-v2-appstoreversionexperiments */
async function createExperiment({
  client,
  appId,
  experimentName,
  plannedExperiment,
}: CreateExperimentOptions): Promise<string> {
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

interface SaveTreatmentsOptions {
  client: AppleReleaseClient;
  experimentId: string;
  plannedTreatments: AppleExperimentTreatments;
  liveTreatments: Map<string, AppleResource>;
}

/**
 * Creates each missing treatment and updates a changed app icon.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-appstoreversionexperimenttreatments
 * @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-appstoreversionexperimenttreatments-_id_
 */
async function saveTreatments({
  client,
  experimentId,
  plannedTreatments,
  liveTreatments,
}: SaveTreatmentsOptions): Promise<void> {
  for (const [treatmentName, plannedTreatment] of Object.entries(plannedTreatments)) {
    const plannedAppIconName = plannedTreatment.appIconName;
    const liveTreatment = liveTreatments.get(treatmentName) ?? null;

    if (liveTreatment != null) {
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

    if (plannedAppIconName != null) {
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
