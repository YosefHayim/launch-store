import { isMissingResource, type AppleRequestClient } from '#src/apple/client';
import {
  pickAttribute,
  pickResources,
  pickSingleResource,
  type AppleResource,
} from '#src/apple/documents';
import { listVersionLocalizations } from '#src/apple/store-listing/live-state';
import { getAppInfoSnapshot } from '#src/apple/submission-details/live-state';
import type { DoctorCheck } from '#src/preflight/doctor';
import { pickErrorMessage } from '#src/unknown-fields';
import { checkReadiness, type ReadinessFinding, LIST_LIMIT } from '#src/preflight/readiness-check';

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

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-appstoreversions */
export async function checkVersionReadiness(
  client: AppleRequestClient,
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

  if (version == null) {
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

  if (copyright != null) {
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
  client: AppleRequestClient,
  versionId: string,
): Promise<ReadinessFinding> {
  const reviewDetail = await getDemoAccountReviewDetail(client, versionId);

  if (reviewDetail == null) {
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
  client: AppleRequestClient,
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
    if (isMissingResource(error)) {
      return null;
    }

    throw error;
  }
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-appstoreversionlocalizations-_id_-placements */
async function findScreenshotReadiness(
  client: AppleRequestClient,
  versionId: string,
): Promise<ReadinessFinding> {
  const localizationsByLocale = await listVersionLocalizations(client, versionId);

  if (localizationsByLocale.size == 0) {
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
  const localesWithoutScreenshots = localesWithScreenshots
    .filter(function isMissingScreenshots(localeScreenshots) {
      return !localeScreenshots.hasRequiredGroup;
    })
    .map(function pickLocale(localeScreenshots) {
      return localeScreenshots.locale;
    });

  if (localesWithoutScreenshots.length == 0) {
    return { isReady: true, detail: 'Every locale has 6.7" or 6.5" iPhone screenshots.' };
  }

  return {
    isReady: false,
    detail: `No 6.7" or 6.5" iPhone screenshots for ${localesWithoutScreenshots.join(', ')}. Add them to ios.screenshots and run launch sync.`,
  };
}

export async function findAgeRatingReadiness(
  client: AppleRequestClient,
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
export async function findExportComplianceReadiness(
  client: AppleRequestClient,
  appId: string,
): Promise<ReadinessFinding> {
  const buildsDocument = await client.request(
    'GET',
    `/builds?filter[app]=${appId}&sort=-uploadedDate&limit=1&fields[builds]=version,usesNonExemptEncryption`,
  );
  const latestBuild = pickResources(buildsDocument)[0];

  if (latestBuild == null) {
    return {
      isReady: false,
      detail:
        'No build is uploaded yet. Set ITSAppUsesNonExemptEncryption in Info.plist before launch upload.',
    };
  }

  const buildNumber = pickAttribute(latestBuild, 'version') ?? latestBuild.id;

  if (typeof latestBuild.attributes?.['usesNonExemptEncryption'] == 'boolean') {
    return { isReady: true, detail: `Build ${buildNumber} answers export compliance.` };
  }

  return {
    isReady: false,
    detail: `Build ${buildNumber} has no export compliance answer. Set ITSAppUsesNonExemptEncryption in Info.plist.`,
  };
}
