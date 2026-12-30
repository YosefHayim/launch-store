// App Store submission details that launch keeps in line with launch.config.ts:
// the age rating, the app categories, the App Review contact, the demo account,
// and the notes for App Review.

import { findApp } from '#src/apple/apps';
import { findEditableVersion } from '#src/apple/app-versions';
import type { LaunchSettings } from '#src/settings/launch-settings';
import type { StoreAccess, StoreSurface, SurfacePlan } from '#src/store-sync/store-surface';
import {
  getAppInfoSnapshot,
  loadRequiredDemoAccountPassword,
  findReviewDetail,
  getVersionIdToEdit,
  type AppInfoSnapshot,
} from '#src/apple/submission-details/live-state';
import {
  listAgeRatingAttributes,
  listCategoryAttributes,
  listReviewAttributes,
  listChangedAttributes,
  listNewVersionChanges,
  listVersionEditBlockers,
} from '#src/apple/submission-details/changes';
import {
  updateAgeRating,
  updateCategories,
  saveReviewDetail,
} from '#src/apple/submission-details/save';

export const submissionDetailsSurface: StoreSurface = {
  name: 'submissionDetails',
  store: 'apple',
  planChanges: planSubmissionDetails,
};

async function planSubmissionDetails(
  settings: LaunchSettings,
  storeAccess: StoreAccess,
): Promise<SurfacePlan | null> {
  const iosApp = settings.ios;

  if (iosApp == null) {
    return null;
  }

  const submissionDetails = iosApp.submissionDetails;

  if (submissionDetails == null) {
    return null;
  }

  const client = await storeAccess.getAppleClient();
  const appleApp = await findApp(client, iosApp.bundleId);
  const [appInfo, editableVersion, demoAccountPassword] = await Promise.all([
    getAppInfoSnapshot(client, appleApp.id),
    findEditableVersion(client, appleApp.id, iosApp.version),
    loadRequiredDemoAccountPassword(storeAccess, iosApp.bundleId, submissionDetails.demoAccount),
  ]);
  const reviewDetail = await findReviewDetail(client, editableVersion);

  const plannedAgeRatingAttributes = listAgeRatingAttributes(submissionDetails.ageRating);
  const plannedCategoryAttributes = listCategoryAttributes(submissionDetails.categories);
  const plannedReviewAttributes = listReviewAttributes(submissionDetails, demoAccountPassword);
  const ageRatingChanges = listChangedAttributes(
    'ageRating',
    appInfo.ageRatingAttributes,
    plannedAgeRatingAttributes,
  );
  const categoryChanges = listChangedAttributes(
    'categories',
    appInfo.categoryIds,
    plannedCategoryAttributes,
  );
  const reviewChanges = listChangedAttributes(
    'reviewDetail',
    reviewDetail?.attributes ?? null,
    plannedReviewAttributes,
  );
  const versionChanges = listNewVersionChanges(editableVersion, iosApp.version);
  const changes = [...versionChanges, ...ageRatingChanges, ...categoryChanges, ...reviewChanges];
  const manualBlockers = listVersionEditBlockers({
    editableVersion,
    appInfo,
    version: iosApp.version,
    hasChanges: changes.length > 0,
  });

  async function applyChanges(): Promise<void> {
    const versionId = await getVersionIdToEdit({
      client,
      appId: appleApp.id,
      editableVersion,
      settings,
    });
    const hasAppInfoChanges = ageRatingChanges.length > 0 || categoryChanges.length > 0;

    if (hasAppInfoChanges) {
      // A new version gets a new app info, so the plan's snapshot may be stale.
      const editableAppInfo = await getAppInfoSnapshot(client, appleApp.id);

      requireEditableAppInfo(editableAppInfo);

      if (ageRatingChanges.length > 0) {
        await updateAgeRating(client, editableAppInfo, plannedAgeRatingAttributes);
      }

      if (categoryChanges.length > 0) {
        await updateCategories(client, editableAppInfo.id, plannedCategoryAttributes);
      }
    }

    if (reviewChanges.length > 0) {
      await saveReviewDetail({
        client,
        versionId,
        reviewDetail,
        plannedAttributes: plannedReviewAttributes,
      });
    }
  }

  return {
    surface: submissionDetailsSurface.name,
    store: 'apple',
    changes,
    manualBlockers,
    applyChanges,
  };
}

export function requireEditableAppInfo(appInfo: AppInfoSnapshot): void {
  if (!appInfo.isEditable) {
    throw new Error(
      'App Store Connect has no editable app info. Create a new version, then run launch sync again.',
    );
  }
}
