import { createMoney, describeMoney, listListingChanges } from '#src/google-play/catalog';
import type { StoreChange } from '#src/store-sync/store-surface';
import { type OneTimeProduct, findBuyOption } from '#src/google-play/one-time-products/live-state';
import type { PlayOneTimeProduct } from '#src/google-play/one-time-products/settings';

/** What one product needs: liveProduct is null when Play does not have it yet. */
export interface ProductUpsert {
  productId: string;
  liveProduct: OneTimeProduct | null;
  plannedProduct: PlayOneTimeProduct;
  changes: StoreChange[];
  isPriceChanged: boolean;
}

export function createProductUpsert(
  productId: string,
  liveProduct: OneTimeProduct | null,
  plannedProduct: PlayOneTimeProduct,
): ProductUpsert {
  const changes = listListingChanges(
    productId,
    liveProduct?.listings ?? [],
    plannedProduct.listings,
  );

  const plannedPrice = plannedProduct.price;
  const livePrice = findLivePrice(liveProduct, plannedPrice.currency);
  const plannedPriceLabel = describeMoney(createMoney(plannedPrice, productId));
  const isPriceChanged = livePrice != plannedPriceLabel;

  if (isPriceChanged) {
    changes.push({ field: `${productId}.price`, live: livePrice, planned: plannedPriceLabel });
  }

  const liveBuyOption = findBuyOption(liveProduct?.purchaseOptions ?? []);

  if (liveBuyOption?.state == 'DRAFT') {
    changes.push({ field: `${productId}.state`, live: 'DRAFT', planned: 'ACTIVE' });
  }

  return { productId, liveProduct, plannedProduct, changes, isPriceChanged };
}

/**
 * The live buy price in a region that charges the planned currency. Other regions hold
 * converted prices that move with exchange rates, so they are not compared.
 */
function findLivePrice(liveProduct: OneTimeProduct | null, currency: string): string | null {
  const buyOption = findBuyOption(liveProduct?.purchaseOptions ?? []);
  const regionalPrices = buyOption?.regionalPricingAndAvailabilityConfigs ?? [];
  const regionalPricing = regionalPrices.find(function isPlannedCurrency(regionPricing) {
    return regionPricing.price?.currencyCode == currency;
  });
  const livePrice = regionalPricing?.price;

  if (livePrice == null) {
    return null;
  }

  return describeMoney(livePrice);
}
