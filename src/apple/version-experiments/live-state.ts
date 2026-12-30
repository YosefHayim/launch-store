import { APPLE_API_V2, type AppleRequestClient, listAllAppleResources } from '#src/apple/client';
import { pickAttribute, type AppleResource } from '#src/apple/documents';

/** launch.config.ts ios settings describe the iOS app, so launch only reads and writes iOS tests. */
export const IOS_PLATFORM = 'IOS';

/** What App Store Connect has now for one test: the test and its treatments by name. */
export interface LiveExperiment {
  experiment: AppleResource;
  treatments: Map<string, AppleResource>;
}

/**
 * Every iOS product page test of the app, keyed by name.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-appstoreversionexperimentsv2
 */
export async function listIosExperiments(
  client: AppleRequestClient,
  appId: string,
): Promise<Map<string, AppleResource>> {
  const listedExperiments = await listAllAppleResources(
    client,
    `/apps/${appId}/appStoreVersionExperimentsV2?limit=200`,
  );
  const liveExperiments = new Map<string, AppleResource>();

  for (const liveExperiment of listedExperiments) {
    const experimentName = pickAttribute(liveExperiment, 'name');
    const isIosExperiment =
      experimentName != null && pickAttribute(liveExperiment, 'platform') == IOS_PLATFORM;

    if (isIosExperiment) {
      liveExperiments.set(experimentName, liveExperiment);
    }
  }

  return liveExperiments;
}

/**
 * The treatments of one test, keyed by name.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v2-appstoreversionexperiments-_id_-appstoreversionexperimenttreatments
 */
export async function listTreatments(
  client: AppleRequestClient,
  experimentId: string,
): Promise<Map<string, AppleResource>> {
  const listedTreatments = await listAllAppleResources(
    client,
    `${APPLE_API_V2}/appStoreVersionExperiments/${experimentId}/appStoreVersionExperimentTreatments?limit=200`,
  );
  const liveTreatments = new Map<string, AppleResource>();

  for (const liveTreatment of listedTreatments) {
    const treatmentName = pickAttribute(liveTreatment, 'name');

    if (treatmentName != null) {
      liveTreatments.set(treatmentName, liveTreatment);
    }
  }

  return liveTreatments;
}
