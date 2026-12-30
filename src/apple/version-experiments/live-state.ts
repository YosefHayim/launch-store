import {
  APPLE_API_V2,
  type AppleRequestClient,
  listAllAppleResources,
} from '#src/apple/connection/client';
import { mapByAttribute, pickAttribute, type AppleResource } from '#src/apple/connection/documents';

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
  const iosExperiments = listedExperiments.filter(function isIosExperiment(liveExperiment) {
    return pickAttribute(liveExperiment, 'platform') == IOS_PLATFORM;
  });

  return mapByAttribute(iosExperiments, 'name');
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

  return mapByAttribute(listedTreatments, 'name');
}
