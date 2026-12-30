// launch plan and launch sync: compare every store surface with launch.config.ts,
// then apply the differences after one confirmation.

import { appleScreenshotsSurface } from '#src/apple/app-screenshots/surface';
import { appleTestersSurface } from '#src/apple/beta-testers';
import { appleInAppPurchasesSurface } from '#src/apple/in-app-purchases/surface';
import { appleSubscriptionsSurface } from '#src/apple/subscriptions/surface';
import { appleOfferCodesSurface } from '#src/apple/offer-codes/surface';
import { appleAppPriceSurface } from '#src/apple/prices';
import { appleCountriesSurface } from '#src/apple/app-availability';
import { appleAccessibilitySurface } from '#src/apple/accessibility-declarations';
import { appleWalletIdsSurface } from '#src/apple/wallet-ids';
import { appleEuDistributionSurface } from '#src/apple/eu-distribution';
import { appleAppEventsSurface } from '#src/apple/app-events/surface';
import { appleCustomProductPagesSurface } from '#src/apple/custom-product-pages/surface';
import { appleAppClipSurface } from '#src/apple/app-clips/surface';
import { appleGameCenterSurface } from '#src/apple/game-center/surface';
import { appleExperimentsSurface } from '#src/apple/version-experiments/surface';
import { appleStoreListingSurface } from '#src/apple/store-listing/surface';
import { NEW_VERSION_FIELD } from '#src/apple/submission-details/changes';
import { submissionDetailsSurface } from '#src/apple/submission-details/surface';
import { confirmChange, type ChangeApproval } from '#src/confirm-change';
import { playStoreImagesSurface } from '#src/google-play/store-images';
import { playDataSafetySurface } from '#src/google-play/data-safety';
import { playStoreListingSurface } from '#src/google-play/store-listing';
import { playTestersSurface } from '#src/google-play/testers';
import { playOneTimeProductsSurface } from '#src/google-play/one-time-products/surface';
import { playSubscriptionsSurface } from '#src/google-play/subscriptions/surface';
import { playCountriesSurface } from '#src/google-play/countries';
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
  const declaredPlans = surfacePlans.filter(
    function isDeclaredPlan(surfacePlan): surfacePlan is SurfacePlan {
      return surfacePlan != null;
    },
  );

  return declaredPlans;
}

/**
 * Keeps the plans that launch can send and asks once before any store write. A plan whose whole
 * area is locked is left out. Throws when a changed plan has a blocker that must be resolved
 * first, such as another open version, and when every changed plan is locked.
 */
export async function approveLaunchPlan(
  surfacePlans: readonly SurfacePlan[],
  approval: ChangeApproval,
): Promise<SurfacePlan[]> {
  const changedPlans = surfacePlans.filter(function hasStoreChanges(surfacePlan) {
    return surfacePlan.changes.length > 0;
  });

  if (changedPlans.length == 0) {
    return [];
  }

  const plansThatStopTheSync = changedPlans.filter(function mustBeResolvedFirst(surfacePlan) {
    return surfacePlan.manualBlockers.some(function stopsTheSync(blocker) {
      return blocker.leavesOut == null;
    });
  });

  if (plansThatStopTheSync.length > 0) {
    throw createBlockedPlansError(plansThatStopTheSync);
  }

  const lockedPlans = listLockedPlans(changedPlans);
  const plansToSend = changedPlans.filter(function isNotLocked(surfacePlan) {
    return !lockedPlans.includes(surfacePlan);
  });

  if (plansToSend.length == 0) {
    throw createBlockedPlansError(lockedPlans);
  }

  const changeCount = countStoreChanges(plansToSend);

  await confirmChange(approval, `Apply ${String(changeCount)} store changes?`);

  return plansToSend;
}

/** The changed plans whose whole area is locked, so launch sync sends none of their changes. */
export function listLockedPlans(surfacePlans: readonly SurfacePlan[]): SurfacePlan[] {
  return surfacePlans.filter(function isLockedArea(surfacePlan) {
    const hasAreaBlocker = surfacePlan.manualBlockers.some(function leavesOutTheArea(blocker) {
      return blocker.leavesOut == 'area';
    });

    return hasAreaBlocker && surfacePlan.changes.length > 0;
  });
}

function createBlockedPlansError(blockedPlans: readonly SurfacePlan[]): Error {
  const blockedSurfaceNames = blockedPlans.map(function pickSurfaceName(surfacePlan) {
    return surfacePlan.surface;
  });

  return new Error(`Resolve the manual blockers first: ${blockedSurfaceNames.join(', ')}.`);
}

/** Several areas can list the same new App Store version, so a new version counts once. */
function countStoreChanges(surfacePlans: readonly SurfacePlan[]): number {
  const storeChanges = surfacePlans.flatMap(function pickChanges(surfacePlan) {
    return surfacePlan.changes;
  });
  const otherChanges = storeChanges.filter(function isNotNewVersion(change) {
    return change.field != NEW_VERSION_FIELD;
  });
  const createsNewVersion = otherChanges.length < storeChanges.length;

  if (createsNewVersion) {
    return otherChanges.length + 1;
  }

  return otherChanges.length;
}

/** How far a launch plan got: the areas that are written, and the one that failed, if any. */
export interface LaunchPlanProgress {
  appliedPlans: SurfacePlan[];
  failure: LaunchPlanFailure | null;
}

export interface LaunchPlanFailure {
  failedPlan: SurfacePlan;
  error: unknown;
}

/** Writes approved plans to the stores, one surface at a time, and stops at the first failure. */
export async function applyPlansUntilFailure(
  approvedPlans: readonly SurfacePlan[],
): Promise<LaunchPlanProgress> {
  const appliedPlans: SurfacePlan[] = [];

  for (const surfacePlan of approvedPlans) {
    try {
      // biome-ignore lint/performance/noAwaitInLoops: store writes are intentionally sequential.
      await surfacePlan.applyChanges();
    } catch (error) {
      return { appliedPlans, failure: { failedPlan: surfacePlan, error } };
    }

    appliedPlans.push(surfacePlan);
  }

  return { appliedPlans, failure: null };
}

/** Writes approved plans to the stores and throws the first failure. */
export async function applyLaunchPlan(approvedPlans: readonly SurfacePlan[]): Promise<void> {
  const { failure } = await applyPlansUntilFailure(approvedPlans);

  if (failure != null) {
    throw failure.error;
  }
}
