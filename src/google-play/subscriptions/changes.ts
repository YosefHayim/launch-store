import { createMoney, describeMoney, listListingChanges } from '#src/google-play/catalog';
import type { StoreChange } from '#src/store-sync/store-surface';
import {
  type Subscription,
  type BasePlanSteps,
  type SubscriptionOffer,
  findBasePlan,
  FREE_TRIAL_OFFER_ID,
  type BasePlan,
} from '#src/google-play/subscriptions/live-state';
import type { PlaySubscription, PlayBasePlan } from '#src/google-play/subscriptions/settings';

/** What one subscription needs: liveSubscription is null when Play does not have it yet. */
export interface SubscriptionUpsert {
  productId: string;
  liveSubscription: Subscription | null;
  plannedSubscription: PlaySubscription;
  changes: StoreChange[];
  basePlanSteps: BasePlanSteps;
}

interface CreateSubscriptionUpsertOptions {
  productId: string;
  liveSubscription: Subscription | null;
  liveTrialOffers: SubscriptionOffer[];
  plannedSubscription: PlaySubscription;
}

export function createSubscriptionUpsert({
  productId,
  liveSubscription,
  liveTrialOffers,
  plannedSubscription,
}: CreateSubscriptionUpsertOptions): SubscriptionUpsert {
  const changes = listListingChanges(
    productId,
    liveSubscription?.listings ?? [],
    plannedSubscription.listings,
  );
  const basePlanSteps: BasePlanSteps = {
    basePlanIdsToActivate: [],
    pricedBasePlanIds: [],
    missingTrialBasePlanIds: [],
    draftTrialBasePlanIds: [],
  };

  for (const [basePlanId, plannedBasePlan] of Object.entries(plannedSubscription.basePlans)) {
    const fieldPrefix = `${productId}.${basePlanId}`;
    const liveBasePlan = findBasePlan(liveSubscription?.basePlans ?? [], basePlanId);

    if (liveBasePlan == null) {
      changes.push({ field: `${fieldPrefix}.period`, live: null, planned: plannedBasePlan.period });
      basePlanSteps.basePlanIdsToActivate.push(basePlanId);
    } else {
      requireSamePeriod(liveBasePlan, plannedBasePlan, fieldPrefix);
    }

    if (liveBasePlan?.state == 'DRAFT') {
      changes.push({ field: `${fieldPrefix}.state`, live: 'DRAFT', planned: 'ACTIVE' });
      basePlanSteps.basePlanIdsToActivate.push(basePlanId);
    }

    const livePrice = findLivePrice(liveBasePlan, plannedBasePlan.price.currency);
    const plannedPriceLabel = describeMoney(createMoney(plannedBasePlan.price, fieldPrefix));

    if (livePrice != plannedPriceLabel) {
      changes.push({ field: `${fieldPrefix}.price`, live: livePrice, planned: plannedPriceLabel });
      basePlanSteps.pricedBasePlanIds.push(basePlanId);
    }

    const plannedTrial = plannedBasePlan.freeTrial;

    if (plannedTrial == null) {
      continue;
    }

    const liveTrialOffer = liveTrialOffers.find(function isBasePlanTrial(liveOffer) {
      return liveOffer.basePlanId == basePlanId;
    });

    if (liveTrialOffer == null) {
      changes.push({ field: `${fieldPrefix}.freeTrial`, live: null, planned: plannedTrial });
      basePlanSteps.missingTrialBasePlanIds.push(basePlanId);
      continue;
    }

    const liveTrial = liveTrialOffer.phases?.[0]?.duration ?? null;

    if (liveTrial != plannedTrial) {
      throw new Error(
        `${fieldPrefix}.freeTrial is ${liveTrial} in Play, not ${plannedTrial}. launch does not edit offers: change or delete offer ${FREE_TRIAL_OFFER_ID} in Play Console.`,
      );
    }

    if (liveTrialOffer.state == 'DRAFT') {
      changes.push({ field: `${fieldPrefix}.freeTrial.state`, live: 'DRAFT', planned: 'ACTIVE' });
      basePlanSteps.draftTrialBasePlanIds.push(basePlanId);
    }
  }

  return { productId, liveSubscription, plannedSubscription, changes, basePlanSteps };
}

/** Play cannot change the billing period of a base plan after it is created. */
function requireSamePeriod(
  liveBasePlan: BasePlan,
  plannedBasePlan: PlayBasePlan,
  fieldPrefix: string,
): void {
  const livePeriod = liveBasePlan.autoRenewingBasePlanType?.billingPeriodDuration ?? null;

  if (livePeriod != plannedBasePlan.period) {
    throw new Error(
      `${fieldPrefix}.period is ${livePeriod} in Play, not ${plannedBasePlan.period}. Play cannot change a base plan period: add a new base plan instead.`,
    );
  }
}

/**
 * The live price in a region that charges the planned currency. Other regions hold
 * converted prices that move with exchange rates, so they are not compared.
 */
function findLivePrice(liveBasePlan: BasePlan | null, currency: string): string | null {
  const basePlanRegion = (liveBasePlan?.regionalConfigs ?? []).find(
    function isPlannedCurrency(basePlanRegion) {
      return basePlanRegion.price?.currencyCode == currency;
    },
  );
  const livePrice = basePlanRegion?.price;

  if (livePrice == null) {
    return null;
  }

  return describeMoney(livePrice);
}
