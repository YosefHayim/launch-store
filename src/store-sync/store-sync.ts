// launch plan and launch sync: compare every store surface with launch.config.ts,
// then apply the differences after one confirmation.

import { appleScreenshotsSurface } from '#src/apple/app-screenshots';
import { appleTestersSurface } from '#src/apple/beta-testers';
import { appleInAppPurchasesSurface } from '#src/apple/in-app-purchases';
import { appleSubscriptionsSurface } from '#src/apple/subscriptions';
import { appleOfferCodesSurface } from '#src/apple/offer-codes';
import { appleAppPriceSurface } from '#src/apple/prices';
import { appleCountriesSurface } from '#src/apple/app-availability';
import { appleAccessibilitySurface } from '#src/apple/accessibility-declarations';
import { appleWalletIdsSurface } from '#src/apple/wallet-ids';
import { appleEuDistributionSurface } from '#src/apple/eu-distribution';
import { appleAppEventsSurface } from '#src/apple/app-events';
import { appleCustomProductPagesSurface } from '#src/apple/custom-product-pages';
import { appleAppClipSurface } from '#src/apple/app-clips';
import { appleGameCenterSurface } from '#src/apple/game-center';
import { appleExperimentsSurface } from '#src/apple/version-experiments';
import { appleStoreListingSurface } from '#src/apple/store-listing';
import { submissionDetailsSurface } from '#src/apple/submission-details';
import { confirmChange, type ChangeApproval } from '#src/confirm-change';
import { playStoreImagesSurface } from '#src/google-play/play-store-images';
import { playDataSafetySurface } from '#src/google-play/play-data-safety';
import { playStoreListingSurface } from '#src/google-play/play-store-listing';
import { playTestersSurface } from '#src/google-play/play-testers';
import { playOneTimeProductsSurface } from '#src/google-play/play-one-time-products';
import { playSubscriptionsSurface } from '#src/google-play/play-subscriptions';
import { playCountriesSurface } from '#src/google-play/play-countries';
import type { LaunchSettings } from '#src/settings/launch-settings';
import {
  createStoreAccess,
  type StoreAccess,
  type StoreSurface,
  type SurfacePlan,
} from '#src/store-sync/store-surface';

export const storeSurfaces: StoreSurface[] = [
  submissionDetailsSurface,
  appleStoreListingSurface,
  appleScreenshotsSurface,
  appleTestersSurface,
  appleInAppPurchasesSurface,
  appleSubscriptionsSurface,
  appleOfferCodesSurface,
  appleAppPriceSurface,
  appleCountriesSurface,
  appleAccessibilitySurface,
  appleWalletIdsSurface,
  appleEuDistributionSurface,
  appleAppEventsSurface,
  appleCustomProductPagesSurface,
  appleAppClipSurface,
  appleGameCenterSurface,
  appleExperimentsSurface,
  playStoreListingSurface,
  playStoreImagesSurface,
  playDataSafetySurface,
  playTestersSurface,
  playOneTimeProductsSurface,
  playSubscriptionsSurface,
  playCountriesSurface,
];

export interface LaunchPlanDependencies {
  storeAccess?: StoreAccess;
  surfaces?: readonly StoreSurface[];
}

/** Read-only: asks each surface what it would change. */
export async function planLaunch(
  settings: LaunchSettings,
  dependencies: LaunchPlanDependencies = {},
): Promise<SurfacePlan[]> {
  const storeAccess = dependencies.storeAccess ?? createStoreAccess();
  const surfaces = dependencies.surfaces ?? storeSurfaces;
  const surfacePlans = await Promise.all(
    surfaces.map(function planSurface(surface) {
      return surface.planChanges(settings, storeAccess);
    }),
  );
  const filteringDeclaredPlans = surfacePlans.filter(
    function isDeclaredPlan(surfacePlan): surfacePlan is SurfacePlan {
      return surfacePlan != null;
    },
  );

  return filteringDeclaredPlans;
}

/**
 * Keeps the plans that have changes and asks once before any store write.
 * Throws when a changed plan still has manual blockers.
 */
export async function approveLaunchPlan(
  surfacePlans: readonly SurfacePlan[],
  approval: ChangeApproval,
): Promise<SurfacePlan[]> {
  const filteringChangedPlans = surfacePlans.filter(function hasStoreChanges(surfacePlan) {
    return surfacePlan.changes.length > 0;
  });
  const hasNoChangedPlans = filteringChangedPlans.length == 0;

  if (hasNoChangedPlans) {
    return [];
  }

  const filteringBlockedPlans = filteringChangedPlans.filter(
    function hasManualBlockers(surfacePlan) {
      return surfacePlan.manualBlockers.length > 0;
    },
  );
  const hasBlockedPlans = filteringBlockedPlans.length > 0;

  if (hasBlockedPlans) {
    const blockedSurfaceNames = filteringBlockedPlans
      .map(function pickSurfaceName(surfacePlan) {
        return surfacePlan.surface;
      })
      .join(', ');

    throw new Error(`Resolve the manual blockers first: ${blockedSurfaceNames}.`);
  }

  const countingStoreChanges = filteringChangedPlans.reduce(function addChangeCount(
    changeCount,
    surfacePlan,
  ) {
    return changeCount + surfacePlan.changes.length;
  }, 0);

  await confirmChange(approval, `Apply ${String(countingStoreChanges)} store changes?`);

  return filteringChangedPlans;
}

/** Writes approved plans to the stores, one surface at a time. */
export async function applyLaunchPlan(approvedPlans: readonly SurfacePlan[]): Promise<void> {
  // Surfaces apply one at a time so a failure stops before the next store write.
  for (const surfacePlan of approvedPlans) {
    // biome-ignore lint/performance/noAwaitInLoops: store writes are intentionally sequential.
    await surfacePlan.applyChanges();
  }
}
