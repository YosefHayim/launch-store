import { listDocumentResources, pickAttribute, pickRelationshipId } from '#src/apple/documents';
import {
  type AppleRequestClient,
  listAllApplePages,
  listAllAppleResources,
} from '#src/apple/client';
import { type SubscriptionUpsert, hasFieldChange } from '#src/apple/subscriptions/changes';
import { listRunningOffers, type RunningOffer } from '#src/apple/subscriptions/live-state';
import type { IntroductoryOffer } from '#src/apple/subscriptions/settings';

/** The price point and equalization lists allow at most 8000 per page, enough for every territory. */
const PRICE_POINTS_PAGE_SIZE = 8000;

/** One territory's price point that equals the base price. */
export interface EqualPricePoint {
  territory: string;
  pricePointId: string;
}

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
    territory: plannedPrice.territory,
    amount: plannedPrice.amount,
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
    territory,
    amount: offerAmount,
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

interface FindPricePointIdOptions {
  client: AppleRequestClient;
  subscriptionId: string;
  label: string;
  territory: string;
  amount: string;
}

/**
 * Apple sells at fixed price tiers, so the amount must equal one tier of the territory.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-subscriptions-_id_-pricepoints
 */
export async function findPricePointId({
  client,
  subscriptionId,
  label,
  territory,
  amount,
}: FindPricePointIdOptions): Promise<string> {
  const pricePoints = await listAllAppleResources(
    client,
    `/subscriptions/${subscriptionId}/pricePoints?filter[territory]=${encodeURIComponent(territory)}&fields[subscriptionPricePoints]=customerPrice&limit=${PRICE_POINTS_PAGE_SIZE}`,
  );
  const plannedAmount = Number(amount);
  const pricePoint = pricePoints.find(function isPlannedTier(candidate) {
    const customerPrice = pickAttribute(candidate, 'customerPrice');

    return customerPrice != null && Number(customerPrice) == plannedAmount;
  });

  if (pricePoint == null) {
    throw new Error(
      `${label}: Apple has no ${amount} price in ${territory}. Pick an Apple price tier.`,
    );
  }

  return pricePoint.id;
}

/**
 * The base price point and the price points Apple sets as equal in every other territory.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-subscriptionpricepoints-_id_-equalizations
 */
export async function listEqualPricePoints(
  client: AppleRequestClient,
  baseTerritory: string,
  basePricePointId: string,
): Promise<EqualPricePoint[]> {
  const equalizationsPages = await listAllApplePages(
    client,
    `/subscriptionPricePoints/${basePricePointId}/equalizations?include=territory&fields[subscriptionPricePoints]=territory&fields[territories]=currency&limit=${PRICE_POINTS_PAGE_SIZE}`,
  );
  const equalPricePoints: EqualPricePoint[] = [
    { territory: baseTerritory, pricePointId: basePricePointId },
  ];

  for (const pricePointFields of equalizationsPages.flatMap(listDocumentResources)) {
    const territory = pickRelationshipId(pricePointFields, 'territory');
    const pricePointId = pricePointFields['id'];
    const hasTerritory = territory != null && typeof pricePointId == 'string';

    if (hasTerritory) {
      equalPricePoints.push({ territory, pricePointId });
    }
  }

  return equalPricePoints;
}
