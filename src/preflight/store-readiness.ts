// Store review readiness: what App Store and Play review need that the build alone does not prove.
// Every gap is a warning, so `launch upload` still runs; the store itself rejects an incomplete submission.

import type { AppleRequestClient } from '#src/apple/connection/client';
import { pickAttribute, pickResources } from '#src/apple/connection/documents';
import { listPlayTracks } from '#src/google-play/tracks';
import type { PlayEditClient } from '#src/google-play/client';
import type { DoctorCheck } from '#src/preflight/doctor';
import { pickFields, pickString } from '#src/unknown-fields';
import {
  checkVersionReadiness,
  findAgeRatingReadiness,
  findExportComplianceReadiness,
} from '#src/preflight/version-readiness';
import { checkReadiness, type ReadinessFinding, LIST_LIMIT } from '#src/preflight/readiness-check';

const MISSING_METADATA = 'MISSING_METADATA';

export async function checkAppleReadiness(
  client: AppleRequestClient,
  appId: string,
  plannedVersion: string,
): Promise<DoctorCheck[]> {
  const [versionChecks, appChecks] = await Promise.all([
    checkVersionReadiness(client, appId, plannedVersion),
    Promise.all([
      checkReadiness('apple.ageRating', 'Age rating', function findAgeRating() {
        return findAgeRatingReadiness(client, appId);
      }),
      checkReadiness(
        'apple.exportCompliance',
        'Export compliance',
        function findExportCompliance() {
          return findExportComplianceReadiness(client, appId);
        },
      ),
      checkReadiness(
        'apple.distributionCertificate',
        'Distribution certificate',
        function findDistributionCertificate() {
          return findDistributionCertificateReadiness(client);
        },
      ),
      checkReadiness('apple.products', 'In-app products', function findProducts() {
        return findProductReadiness(client, appId);
      }),
    ]),
  ]);

  return [...versionChecks, ...appChecks];
}

export async function checkPlayReadiness(
  playClient: PlayEditClient,
  packageName: string,
): Promise<DoctorCheck[]> {
  const firstUploadCheck = await checkReadiness(
    'google.firstUpload',
    'First Play upload',
    async function findFirstUpload() {
      const tracks = await listPlayTracks(playClient, packageName);
      const hasUploadedRelease = tracks.some(function hasReleasedBundle(track) {
        return track.releases.some(function hasVersionCode(release) {
          return release.versionCodes.length > 0;
        });
      });

      if (hasUploadedRelease) {
        return { isReady: true, detail: 'Play has a release in at least one track.' };
      }

      return {
        isReady: false,
        detail:
          'Play has no release in any track yet. Upload the first bundle once in Play Console.',
        manualStepUrl: 'https://play.google.com/console',
      };
    },
  );

  return [firstUploadCheck];
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-certificates */
async function findDistributionCertificateReadiness(
  client: AppleRequestClient,
): Promise<ReadinessFinding> {
  const certificatesDocument = await client.request(
    'GET',
    `/certificates?filter[certificateType]=DISTRIBUTION,IOS_DISTRIBUTION&fields[certificates]=expirationDate,certificateType&limit=${String(LIST_LIMIT)}`,
  );
  const now = Date.now();
  const hasValidCertificate = pickResources(certificatesDocument).some(
    function isUnexpired(certificate) {
      const expirationDate = pickAttribute(certificate, 'expirationDate');

      return expirationDate != null && Date.parse(expirationDate) > now;
    },
  );

  if (hasValidCertificate) {
    return { isReady: true, detail: 'An unexpired distribution certificate exists.' };
  }

  return {
    isReady: false,
    detail: 'No unexpired distribution certificate. launch upload creates one.',
  };
}

/**
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-inapppurchasesv2
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-subscriptiongroups
 */
async function findProductReadiness(
  client: AppleRequestClient,
  appId: string,
): Promise<ReadinessFinding> {
  const [inAppPurchasesDocument, subscriptionGroupsDocument] = await Promise.all([
    client.request(
      'GET',
      `/apps/${appId}/inAppPurchasesV2?filter[state]=${MISSING_METADATA}&fields[inAppPurchases]=productId&limit=${String(LIST_LIMIT)}`,
    ),
    client.request(
      'GET',
      `/apps/${appId}/subscriptionGroups?include=subscriptions&fields[subscriptions]=productId,state&filter[subscriptions.state]=${MISSING_METADATA}&limit=${String(LIST_LIMIT)}`,
    ),
  ]);
  const incompleteProductIds = [
    ...pickResources(inAppPurchasesDocument).map(function pickProductId(inAppPurchase) {
      return pickAttribute(inAppPurchase, 'productId') ?? inAppPurchase.id;
    }),
    ...listIncompleteSubscriptionIds(subscriptionGroupsDocument.included),
  ];

  if (incompleteProductIds.length == 0) {
    return { isReady: true, detail: 'No in-app product is missing metadata.' };
  }

  return {
    isReady: false,
    detail: `Missing metadata: ${incompleteProductIds.join(', ')}. Complete them in launch.config and run launch sync.`,
  };
}

/** Subscription product IDs, from a document's included list, that Apple marks as missing metadata. */
function listIncompleteSubscriptionIds(includedList: unknown): string[] {
  if (!Array.isArray(includedList)) {
    return [];
  }

  const subscriptionIds: string[] = [];

  for (const included of includedList) {
    const includedFields = pickFields(included);
    const attributes = pickFields(includedFields?.['attributes']);
    const isSubscription = includedFields?.['type'] == 'subscriptions';
    const isMissingMetadata = attributes?.['state'] == MISSING_METADATA;

    if (isSubscription && isMissingMetadata) {
      subscriptionIds.push(pickString(attributes, 'productId') ?? String(includedFields['id']));
    }
  }

  return subscriptionIds;
}
