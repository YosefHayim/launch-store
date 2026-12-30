// What subscriptions and their offer codes share: the Apple price points of a subscription in
// every territory, and the terms of an offer.

import {
  type AppleRequestClient,
  listAllApplePages,
  listAllAppleResources,
} from '#src/apple/connection/client';
import { listDocumentResources, pickRelationshipId } from '#src/apple/connection/documents';
import { priceRules } from '#src/apple/price-rules';
import type { ApplePrice } from '#src/apple/prices';

/** The price point and equalization lists allow at most 8000 per page, enough for every territory. */
const PRICE_POINTS_PAGE_SIZE = 8000;

/** One territory's price point that equals the base price. */
export interface EqualPricePoint {
  territory: string;
  pricePointId: string;
}

/** The terms of an introductory offer or offer code as App Store Connect has them. */
export interface OfferTerms {
  mode: string | null;
  duration: string | null;
  periods: number | null;
  amount: string | null;
}

interface FindPricePointIdOptions {
  client: AppleRequestClient;
  subscriptionId: string;
  label: string;
  plannedPrice: ApplePrice;
}

/**
 * Apple sells at fixed price tiers, so the amount must equal one tier of the territory.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-subscriptions-_id_-pricepoints
 */
export async function findPricePointId({
  client,
  subscriptionId,
  label,
  plannedPrice,
}: FindPricePointIdOptions): Promise<string> {
  const pricePoints = await listAllAppleResources(
    client,
    `/subscriptions/${subscriptionId}/pricePoints?filter[territory]=${encodeURIComponent(plannedPrice.territory)}&fields[subscriptionPricePoints]=customerPrice&limit=${PRICE_POINTS_PAGE_SIZE}`,
  );

  return priceRules.findTier(pricePoints, plannedPrice, label).id;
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

/** Offer terms as one line, such as "FREE_TRIAL ONE_WEEK x1" or "PAY_AS_YOU_GO ONE_MONTH x3 at 0.99". */
export function createOfferTermsLabel(offerTerms: OfferTerms | null): string {
  if (offerTerms == null) {
    return 'none';
  }

  const termsLabel = `${offerTerms.mode} ${offerTerms.duration} x${offerTerms.periods}`;
  const isFreeTrial = offerTerms.mode == 'FREE_TRIAL';
  const hasNoAmount = offerTerms.amount == null;

  if (isFreeTrial || hasNoAmount) {
    return termsLabel;
  }

  return `${termsLabel} at ${Number(offerTerms.amount)}`;
}
