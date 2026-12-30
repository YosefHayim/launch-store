import { APPLE_API_V2, type AppleRequestClient } from '#src/apple/connection/client';
import { pickCreatedResource } from '#src/apple/connection/documents';
import type { AppleExperiment } from '#src/apple/version-experiments/settings';
import type { ChangedTreatment, ExperimentChanges } from '#src/apple/version-experiments/changes';
import { type LiveExperiment, IOS_PLATFORM } from '#src/apple/version-experiments/live-state';

/** One test to create or update, with what App Store Connect has now and what the plan showed. */
export interface ExperimentWrite {
  experimentName: string;
  plannedExperiment: AppleExperiment;
  liveExperiment: LiveExperiment | null;
  experimentChanges: ExperimentChanges;
  isStarting: boolean;
}

/**
 * Creates a missing test, updates a changed one, and starts an accepted one.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v2-appstoreversionexperiments-_id_
 */
export async function saveExperiment(
  client: AppleRequestClient,
  appId: string,
  experimentWrite: ExperimentWrite,
): Promise<void> {
  const { experimentName, plannedExperiment, liveExperiment } = experimentWrite;
  const { isTrafficChanged, changedTreatments } = experimentWrite.experimentChanges;

  if (liveExperiment == null) {
    const experimentId = await createExperiment({
      client,
      appId,
      experimentName,
      plannedExperiment,
    });

    await saveTreatments(client, experimentId, changedTreatments);

    return;
  }

  const experimentId = liveExperiment.experiment.id;

  if (isTrafficChanged) {
    await patchExperiment(client, experimentId, {
      trafficProportion: plannedExperiment.trafficProportion,
    });
  }

  await saveTreatments(client, experimentId, changedTreatments);

  if (experimentWrite.isStarting) {
    await patchExperiment(client, experimentId, { started: true });
  }
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v2-appstoreversionexperiments-_id_ */
async function patchExperiment(
  client: AppleRequestClient,
  experimentId: string,
  changedAttributes: { trafficProportion?: number; started?: boolean },
): Promise<void> {
  await client.request('PATCH', `${APPLE_API_V2}/appStoreVersionExperiments/${experimentId}`, {
    data: { type: 'appStoreVersionExperiments', id: experimentId, attributes: changedAttributes },
  });
}

interface CreateExperimentOptions {
  client: AppleRequestClient;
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

/**
 * Creates each missing treatment and updates a changed app icon.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-appstoreversionexperimenttreatments
 * @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-appstoreversionexperimenttreatments-_id_
 */
async function saveTreatments(
  client: AppleRequestClient,
  experimentId: string,
  changedTreatments: readonly ChangedTreatment[],
): Promise<void> {
  for (const { treatmentName, liveTreatment, changedAppIconName } of changedTreatments) {
    if (liveTreatment != null) {
      // biome-ignore lint/performance/noAwaitInLoops: one treatment at a time keeps a failure easy to trace.
      await client.request('PATCH', `/appStoreVersionExperimentTreatments/${liveTreatment.id}`, {
        data: {
          type: 'appStoreVersionExperimentTreatments',
          id: liveTreatment.id,
          attributes: { appIconName: changedAppIconName },
        },
      });

      continue;
    }

    const treatmentAttributes: Record<string, string> = { name: treatmentName };

    if (changedAppIconName != null) {
      treatmentAttributes['appIconName'] = changedAppIconName;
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
