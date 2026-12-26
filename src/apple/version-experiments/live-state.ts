import { APPLE_API_V2, type AppleReleaseClient } from '#src/apple/client';
import {
  pickAttribute,
  pickNextPageUrl,
  pickResources,
  type AppleResource,
} from '#src/apple/documents';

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
export async function listTreatments(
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

    if (treatmentName != null) {
      liveTreatments.set(treatmentName, liveTreatment);
    }
  }

  return liveTreatments;
}
