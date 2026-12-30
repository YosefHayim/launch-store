import type { AppleRequestClient } from '#src/apple/connection/client';
import {
  type EqualPricePoint,
  findPricePointId,
  listEqualPricePoints,
} from '#src/apple/subscription-pricing';
import { type SubscriptionUpsert, hasFieldChange } from '#src/apple/subscriptions/changes';
import { listRunningOffers, type RunningOffer } from '#src/apple/subscriptions/live-state';
import type { IntroductoryOffer } from '#src/apple/subscriptions/settings';

/** The price point of every territory for the planned price, or none when the price did not change. */
export async function listChangedEqualPrices(
  client: AppleRequestClient,
  subscriptionId: string,
  subscriptionUpsert: SubscriptionUpsert,
): Promise<EqualPricePoint[]> {
  if (!hasFieldChange(subscriptionUpsert, 'price')) {
    return [];
  }

  const plannedPrice = subscriptionUpsert.plannedSubscription.price;
  const pricePointId = await findPricePointId({
    client,
    subscriptionId,
    label: `${subscriptionUpsert.label}.price`,
    plannedPrice,
  });
  const equalPrices = await listEqualPricePoints(client, plannedPrice.territory, pricePointId);

  return putBaseTerritoryLast(equalPrices, plannedPrice.territory);
}

/**
 * The next sync reads only the base territory. Saving it last means that a save that
 * stopped halfway still shows as a change, so the next sync finishes it.
 */
function putBaseTerritoryLast(
  equalPrices: EqualPricePoint[],
  baseTerritory: string,
): EqualPricePoint[] {
  const basePrices = equalPrices.filter(function isBasePrice(equalPrice) {
    return equalPrice.territory == baseTerritory;
  });
  const otherPrices = equalPrices.filter(function isOtherPrice(equalPrice) {
    return equalPrice.territory != baseTerritory;
  });

  return [...otherPrices, ...basePrices];
}

/**
 * The price point of every territory that still misses the planned offer, or none when no
 * offer is new. A free trial has no price, so its territories come from the base price.
 */
export async function listNewOfferPrices(
  client: AppleRequestClient,
  subscriptionId: string,
  subscriptionUpsert: SubscriptionUpsert,
): Promise<EqualPricePoint[]> {
  const plannedSubscription = subscriptionUpsert.plannedSubscription;
  const plannedOffer = plannedSubscription.introductoryOffer;
  const hasNoNewOffer =
    plannedOffer == null || !hasFieldChange(subscriptionUpsert, 'introductoryOffer');

  if (hasNoNewOffer) {
    return [];
  }

  const territory = plannedSubscription.price.territory;
  const offerAmount = plannedOffer.amount ?? plannedSubscription.price.amount;

  const pricePointId = await findPricePointId({
    client,
    subscriptionId,
    label: `${subscriptionUpsert.label}.introductoryOffer`,
    plannedPrice: { territory, amount: offerAmount },
  });
  const equalPrices = await listEqualPricePoints(client, territory, pricePointId);
  const runningOffers = await listRunningOffers(client, subscriptionId);
  const missingOfferPrices = equalPrices.filter(function isOfferMissing(equalPrice) {
    return !runningOffers.some(function isPlannedOffer(runningOffer) {
      return (
        runningOffer.territory == equalPrice.territory &&
        hasPlannedTerms(runningOffer, plannedOffer, equalPrice.pricePointId)
      );
    });
  });

  return putBaseTerritoryLast(missingOfferPrices, territory);
}

function hasPlannedTerms(
  runningOffer: RunningOffer,
  plannedOffer: IntroductoryOffer,
  plannedPricePointId: string,
): boolean {
  const hasSameTerms =
    runningOffer.mode == plannedOffer.mode &&
    runningOffer.duration == plannedOffer.duration &&
    runningOffer.periods == plannedOffer.periods;

  if (plannedOffer.mode == 'FREE_TRIAL') {
    return hasSameTerms;
  }

  return hasSameTerms && runningOffer.pricePointId == plannedPricePointId;
}
