import {
  listDocumentResources,
  pickAttribute,
  pickRelationshipId,
  pickResources,
  type AppleDocument,
} from '#src/apple/documents';
import type { AppleRequestClient } from '#src/apple/client';
import { type SubscriptionUpsert, hasFieldChange } from '#src/apple/subscriptions/changes';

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

  return listEqualPricePoints(client, plannedPrice.territory, pricePointId);
}

/**
 * The price point of every territory for a new offer, or none when no offer is new. A free
 * trial has no price, so its territories come from the base price.
 */
export async function listNewOfferPrices(
  client: AppleRequestClient,
  subscriptionId: string,
  subscriptionUpsert: SubscriptionUpsert,
): Promise<EqualPricePoint[]> {
  if (!hasFieldChange(subscriptionUpsert, 'introductoryOffer')) {
    return [];
  }

  const plannedSubscription = subscriptionUpsert.plannedSubscription;
  const territory = plannedSubscription.price.territory;
  let offerAmount = plannedSubscription.price.amount;
  const plannedOfferAmount = plannedSubscription.introductoryOffer?.amount ?? null;

  if (plannedOfferAmount != null) {
    offerAmount = plannedOfferAmount;
  }

  const pricePointId = await findPricePointId({
    client,
    subscriptionId,
    label: `${subscriptionUpsert.label}.introductoryOffer`,
    territory,
    amount: offerAmount,
  });

  return listEqualPricePoints(client, territory, pricePointId);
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
  const pricePointsDocument = await client.request(
    'GET',
    `/subscriptions/${subscriptionId}/pricePoints?filter[territory]=${encodeURIComponent(territory)}&fields[subscriptionPricePoints]=customerPrice&limit=${PRICE_POINTS_PAGE_SIZE}`,
  );
  const plannedAmount = Number(amount);
  const pricePoint = pickResources(pricePointsDocument).find(function isPlannedTier(candidate) {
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
  const equalizationsDocument: AppleDocument = await client.request(
    'GET',
    `/subscriptionPricePoints/${basePricePointId}/equalizations?include=territory&fields[subscriptionPricePoints]=territory&fields[territories]=currency&limit=${PRICE_POINTS_PAGE_SIZE}`,
  );
  const equalPricePoints: EqualPricePoint[] = [
    { territory: baseTerritory, pricePointId: basePricePointId },
  ];

  for (const pricePointFields of listDocumentResources(equalizationsDocument)) {
    const territory = pickRelationshipId(pricePointFields, 'territory');
    const pricePointId = pricePointFields['id'];
    const hasTerritory = territory != null && typeof pricePointId == 'string';

    if (hasTerritory) {
      equalPricePoints.push({ territory, pricePointId });
    }
  }

  return equalPricePoints;
}
