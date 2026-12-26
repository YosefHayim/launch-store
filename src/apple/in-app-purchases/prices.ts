import { APPLE_API_V2, type AppleReleaseClient } from '#src/apple/client';
import { pickAttribute, pickResources } from '#src/apple/documents';
import type { ApplePrice } from '#src/apple/prices';
import type { InAppPurchaseUpsert } from '#src/apple/in-app-purchases/changes';
import { IN_APP_PURCHASES_LABEL } from '#src/apple/in-app-purchases/settings';

/** The price point list allows at most 8000 per page, enough for every tier of one territory. */
const PRICE_POINTS_PAGE_SIZE = 8000;

/** The price tier to set, or null when the price did not change. */
export async function findChangedPricePointId(
  client: AppleReleaseClient,
  inAppPurchaseId: string,
  productUpsert: InAppPurchaseUpsert,
): Promise<string | null> {
  const priceField = `${productUpsert.productId}.price`;
  const isPriceChanged = productUpsert.changes.some(function isPriceChange(change) {
    return change.field == priceField;
  });

  if (!isPriceChanged) {
    return null;
  }

  return findPricePointId({
    client,
    inAppPurchaseId,
    productId: productUpsert.productId,
    plannedPrice: productUpsert.plannedProduct.price,
  });
}

interface FindPricePointIdOptions {
  client: AppleReleaseClient;
  inAppPurchaseId: string;
  productId: string;
  plannedPrice: ApplePrice;
}

/**
 * Apple sells at fixed price tiers, so the amount must equal one tier of the territory.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v2-inapppurchases-_id_-pricepoints
 */
async function findPricePointId({
  client,
  inAppPurchaseId,
  productId,
  plannedPrice,
}: FindPricePointIdOptions): Promise<string> {
  const pricePointsDocument = await client.request(
    'GET',
    `${APPLE_API_V2}/inAppPurchases/${inAppPurchaseId}/pricePoints?filter[territory]=${encodeURIComponent(plannedPrice.territory)}&fields[inAppPurchasePricePoints]=customerPrice&limit=${PRICE_POINTS_PAGE_SIZE}`,
  );
  const plannedAmount = Number(plannedPrice.amount);
  const pricePoint = pickResources(pricePointsDocument).find(function isPlannedTier(candidate) {
    const customerPrice = pickAttribute(candidate, 'customerPrice');

    return customerPrice != null && Number(customerPrice) == plannedAmount;
  });

  if (pricePoint == null) {
    throw new Error(
      `${IN_APP_PURCHASES_LABEL}.${productId}.price: Apple has no ${plannedPrice.amount} price in ${plannedPrice.territory}. Pick an Apple price tier.`,
    );
  }

  return pricePoint.id;
}
