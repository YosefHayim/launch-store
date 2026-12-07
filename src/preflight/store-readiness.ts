// Store review readiness: what App Store and Play review need that the build alone does not prove.
// Every gap is a warning, so `launch upload` still runs; the store itself rejects an incomplete submission.

import {
  isMissingResource,
  pickAttribute,
  pickResources,
  pickSingleResource,
  type AppleReleaseClient,
  type AppleResource,
} from '#src/apple/client';
import { listVersionLocalizations } from '#src/apple/store-listing';
import { getAppInfoSnapshot } from '#src/apple/submission-details';
import { listPlayTracks, type PlayEditClient } from '#src/google-play/play-releases';
import type { DoctorCheck } from '#src/preflight/doctor';
import { pickErrorMessage, pickFields, pickString } from '#src/unknown-fields';

/** What one readiness check found: whether review can pass on this point, and why not. */
interface ReadinessFinding {
  isReady: boolean;
  detail: string;
  /** Set when only a person in the store UI can close the gap. */
  manualStepUrl?: string;
}

/**
 * States a version reaches only after it was submitted, and Apple accepts a submission
 * only once App Privacy is complete.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/appstoreversionstate
 */
const SUBMITTED_VERSION_STATES = new Set([
  'WAITING_FOR_REVIEW',
  'IN_REVIEW',
  'PENDING_DEVELOPER_RELEASE',
  'PENDING_APPLE_RELEASE',
  'PROCESSING_FOR_APP_STORE',
  'READY_FOR_SALE',
  'PREORDER_READY_FOR_SALE',
  'REPLACED_WITH_NEW_VERSION',
  'DEVELOPER_REMOVED_FROM_SALE',
  'REMOVED_FROM_SALE',
]);

/** iPhone screenshot sizes App Store review requires; one of them is enough. */
const REQUIRED_IPHONE_SCREENSHOT_GROUPS = new Set(['APP_IPHONE_67', 'APP_IPHONE_65']);

const APP_PRIVACY_URL = 'https://appstoreconnect.apple.com/apps';
const MISSING_METADATA = 'MISSING_METADATA';
const LIST_LIMIT = 200;

export async function checkAppleReadiness(
  client: AppleReleaseClient,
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

async function checkReadiness(
  code: string,
  label: string,
  findReadiness: () => Promise<ReadinessFinding>,
): Promise<DoctorCheck> {
  try {
    const finding = await findReadiness();

    if (finding.isReady) {
      return { code, label, status: 'ok', detail: finding.detail };
    }

    const manualStepUrl = finding.manualStepUrl;
    const hasManualStep = manualStepUrl != null;

    if (hasManualStep) {
      return {
        code,
        label,
        status: 'warn',
        detail: finding.detail,
        manual: true,
        url: manualStepUrl,
      };
    }

    return { code, label, status: 'warn', detail: finding.detail };
  } catch (error) {
    return { code, label, status: 'warn', detail: pickErrorMessage(error) };
  }
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-appstoreversions */
async function checkVersionReadiness(
  client: AppleReleaseClient,
  appId: string,
  plannedVersion: string,
): Promise<DoctorCheck[]> {
  let versions: AppleResource[];

  try {
    const versionsDocument = await client.request(
      'GET',
      `/apps/${appId}/appStoreVersions?limit=50&fields[appStoreVersions]=versionString,appStoreState,copyright`,
    );

    versions = pickResources(versionsDocument);
  } catch (error) {
    return [
      {
        code: 'apple.version',
        label: 'App Store version',
        status: 'warn',
        detail: pickErrorMessage(error),
      },
    ];
  }

  const privacyCheck = await checkReadiness(
    'apple.privacy',
    'App Privacy',
    async function findPrivacy() {
      return findPrivacyReadiness(versions);
    },
  );
  const version = versions.find(function isPlannedVersion(candidate) {
    return pickAttribute(candidate, 'versionString') == plannedVersion;
  });
  const hasNoPlannedVersion = version == null;

  if (hasNoPlannedVersion) {
    return [
      privacyCheck,
      {
        code: 'apple.version',
        label: 'App Store version',
        status: 'warn',
        detail: `Version ${plannedVersion} does not exist yet; launch submit creates it. Run launch doctor again after that to check its copyright, demo account, and screenshots.`,
      },
    ];
  }

  const plannedVersionChecks = await Promise.all([
    checkReadiness('apple.copyright', 'Copyright', async function findCopyright() {
      return findCopyrightReadiness(version);
    }),
    checkReadiness('apple.demoAccount', 'Review demo account', function findDemoAccount() {
      return findDemoAccountReadiness(client, version.id);
    }),
    checkReadiness('apple.screenshots', 'iPhone screenshots', function findScreenshots() {
      return findScreenshotReadiness(client, version.id);
    }),
  ]);

  return [privacyCheck, ...plannedVersionChecks];
}

function findPrivacyReadiness(versions: AppleResource[]): ReadinessFinding {
  const hasSubmittedVersion = versions.some(function isSubmitted(version) {
    const appStoreStatus = pickAttribute(version, 'appStoreState');

    return appStoreStatus != null && SUBMITTED_VERSION_STATES.has(appStoreStatus);
  });

  if (hasSubmittedVersion) {
    return {
      isReady: true,
      detail: 'A version was already submitted, so App Privacy is complete.',
    };
  }

  return {
    isReady: false,
    detail:
      'This is the first submission. Complete App Privacy in App Store Connect; the API cannot set it.',
    manualStepUrl: APP_PRIVACY_URL,
  };
}

function findCopyrightReadiness(version: AppleResource): ReadinessFinding {
  const copyright = pickAttribute(version, 'copyright');
  const hasCopyright = copyright != null;

  if (hasCopyright) {
    return { isReady: true, detail: copyright };
  }

  return {
    isReady: false,
    detail:
      'The version has no copyright. Set ios.submissionDetails.copyright and run launch sync.',
  };
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-appstoreversions-_id_-appstorereviewdetail */
async function findDemoAccountReadiness(
  client: AppleReleaseClient,
  versionId: string,
): Promise<ReadinessFinding> {
  const reviewDetail = await getDemoAccountReviewDetail(client, versionId);
  const hasNoReviewDetail = reviewDetail == null;

  if (hasNoReviewDetail) {
    return {
      isReady: false,
      detail:
        'The version has no App Review details. Set ios.submissionDetails and run launch sync.',
    };
  }

  const isDemoAccountRequired = reviewDetail.attributes?.['demoAccountRequired'] == true;
  const hasDemoAccountName = pickAttribute(reviewDetail, 'demoAccountName') != null;

  if (!isDemoAccountRequired) {
    return { isReady: true, detail: 'App Review needs no demo account.' };
  }

  if (hasDemoAccountName) {
    return { isReady: true, detail: 'App Review has a demo account.' };
  }

  return {
    isReady: false,
    detail:
      'App Review needs a demo account, but none is set. Set ios.submissionDetails.demoAccount and run launch sync.',
  };
}

/** Returns null when the version has no App Review details yet. */
async function getDemoAccountReviewDetail(
  client: AppleReleaseClient,
  versionId: string,
): Promise<AppleResource | null> {
  try {
    // Ask only for these two fields, so the demo password never leaves Apple.
    const reviewDetailDocument = await client.request(
      'GET',
      `/appStoreVersions/${versionId}/appStoreReviewDetail?fields[appStoreReviewDetails]=demoAccountRequired,demoAccountName`,
    );

    return pickSingleResource(reviewDetailDocument);
  } catch (error) {
    const isReviewDetailMissing = isMissingResource(error);

    if (isReviewDetailMissing) {
      return null;
    }

    throw error;
  }
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-appstoreversionlocalizations-_id_-placements */
async function findScreenshotReadiness(
  client: AppleReleaseClient,
  versionId: string,
): Promise<ReadinessFinding> {
  const localizationsByLocale = await listVersionLocalizations(client, versionId);
  const hasNoLocalization = localizationsByLocale.size == 0;

  if (hasNoLocalization) {
    return {
      isReady: false,
      detail: 'The version has no localizations. Set ios.storeListing and run launch sync.',
    };
  }

  const localesWithScreenshots = await Promise.all(
    [...localizationsByLocale].map(async function findLocaleScreenshots([locale, localization]) {
      const placementsDocument = await client.request(
        'GET',
        `/appStoreVersionLocalizations/${localization.id}/placements?filter[placementType]=APP_SCREENSHOT&fields[appAssetLibraryPlacements]=placementGroup&limit=${String(LIST_LIMIT)}`,
      );
      const hasRequiredGroup = pickResources(placementsDocument).some(
        function isRequiredGroup(placement) {
          const placementGroup = pickAttribute(placement, 'placementGroup');

          return placementGroup != null && REQUIRED_IPHONE_SCREENSHOT_GROUPS.has(placementGroup);
        },
      );

      return { locale, hasRequiredGroup };
    }),
  );
  const filteringLocalesWithoutScreenshots = localesWithScreenshots
    .filter(function isMissingScreenshots(localeScreenshots) {
      return !localeScreenshots.hasRequiredGroup;
    })
    .map(function pickLocale(localeScreenshots) {
      return localeScreenshots.locale;
    });
  const hasEveryLocaleScreenshots = filteringLocalesWithoutScreenshots.length == 0;

  if (hasEveryLocaleScreenshots) {
    return { isReady: true, detail: 'Every locale has 6.7" or 6.5" iPhone screenshots.' };
  }

  return {
    isReady: false,
    detail: `No 6.7" or 6.5" iPhone screenshots for ${filteringLocalesWithoutScreenshots.join(', ')}. Add them to ios.screenshots and run launch sync.`,
  };
}

async function findAgeRatingReadiness(
  client: AppleReleaseClient,
  appId: string,
): Promise<ReadinessFinding> {
  const appInfo = await getAppInfoSnapshot(client, appId);
  const ageRatingAttributes = appInfo.ageRatingAttributes;
  const hasAgeRatingAnswers =
    ageRatingAttributes != null &&
    Object.values(ageRatingAttributes).some(function isAnswered(answer) {
      return answer != null;
    });

  if (hasAgeRatingAnswers) {
    return { isReady: true, detail: 'The age rating questions are answered.' };
  }

  return {
    isReady: false,
    detail:
      'The age rating questions are not answered. Set ios.submissionDetails.ageRating and run launch sync.',
  };
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-builds */
async function findExportComplianceReadiness(
  client: AppleReleaseClient,
  appId: string,
): Promise<ReadinessFinding> {
  const buildsDocument = await client.request(
    'GET',
    `/builds?filter[app]=${appId}&sort=-uploadedDate&limit=1&fields[builds]=version,usesNonExemptEncryption`,
  );
  const latestBuild = pickResources(buildsDocument)[0];
  const hasNoBuild = latestBuild == null;

  if (hasNoBuild) {
    return {
      isReady: false,
      detail:
        'No build is uploaded yet. Set ITSAppUsesNonExemptEncryption in Info.plist before launch upload.',
    };
  }

  const buildNumber = pickAttribute(latestBuild, 'version') ?? latestBuild.id;
  const isEncryptionAnswered =
    typeof latestBuild.attributes?.['usesNonExemptEncryption'] == 'boolean';

  if (isEncryptionAnswered) {
    return { isReady: true, detail: `Build ${buildNumber} answers export compliance.` };
  }

  return {
    isReady: false,
    detail: `Build ${buildNumber} has no export compliance answer. Set ITSAppUsesNonExemptEncryption in Info.plist.`,
  };
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-certificates */
async function findDistributionCertificateReadiness(
  client: AppleReleaseClient,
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
  client: AppleReleaseClient,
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
  const hasNoIncompleteProduct = incompleteProductIds.length == 0;

  if (hasNoIncompleteProduct) {
    return { isReady: true, detail: 'No in-app product is missing metadata.' };
  }

  return {
    isReady: false,
    detail: `Missing metadata: ${incompleteProductIds.join(', ')}. Complete them in launch.config and run launch sync.`,
  };
}

/** Subscription product IDs, from a document's included list, that Apple marks as missing metadata. */
function listIncompleteSubscriptionIds(includedList: unknown): string[] {
  const isIncludedList = Array.isArray(includedList);

  if (!isIncludedList) {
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
