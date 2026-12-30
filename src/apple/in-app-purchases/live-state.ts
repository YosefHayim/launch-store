import {
  APPLE_API_V2,
  type AppleRequestClient,
  findAppleResource,
  listAllApplePages,
  listAllAppleResources,
} from '#src/apple/connection/client';
import {
  type AppleResource,
  findIncludedCustomerPrice,
  listDocumentResources,
  mapByAttribute,
  pickAttribute,
} from '#src/apple/connection/documents';
import { getTodayDate, priceRules } from '#src/apple/price-rules';
import {
  type AppleInAppPurchase,
  IN_APP_PURCHASES_LABEL,
} from '#src/apple/in-app-purchases/settings';

/** The product and localization list endpoints allow at most 200 per page. */
const LIST_PAGE_SIZE = 200;

/** A product App Store Connect already has. livePrice is null when it has no price yet. */
export interface LiveInAppPurchase {
  id: string;
  referenceName: string | null;
  localizationsByLocale: Map<string, AppleResource>;
  livePrice: string | null;
}

interface LiveProductSummary {
  id: string;
  referenceName: string | null;
  type: string | null;
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-inapppurchasesv2 */
export async function listLiveProducts(
  client: AppleRequestClient,
  appId: string,
  productIds: string[],
): Promise<Map<string, LiveProductSummary>> {
  const encodedProductIds = productIds.map(function encodeProductId(productId) {
    return encodeURIComponent(productId);
  });
  const liveProducts = await listAllAppleResources(
    client,
    `/apps/${appId}/inAppPurchasesV2?filter[productId]=${encodedProductIds.join(',')}&fields[inAppPurchases]=name,productId,inAppPurchaseType&limit=${LIST_PAGE_SIZE}`,
  );
  const liveProductsByProductId = new Map<string, LiveProductSummary>();

  for (const liveProduct of liveProducts) {
    const productId = pickAttribute(liveProduct, 'productId');

    if (productId != null) {
      liveProductsByProductId.set(productId, {
        id: liveProduct.id,
        referenceName: pickAttribute(liveProduct, 'name'),
        type: pickAttribute(liveProduct, 'inAppPurchaseType'),
      });
    }
  }

  return liveProductsByProductId;
}

interface GetLiveInAppPurchaseOptions {
  client: AppleRequestClient;
  liveSummary: LiveProductSummary | undefined;
  productId: string;
  plannedProduct: AppleInAppPurchase;
}

export async function getLiveInAppPurchase({
  client,
  liveSummary,
  productId,
  plannedProduct,
}: GetLiveInAppPurchaseOptions): Promise<LiveInAppPurchase | null> {
  if (liveSummary == null) {
    return null;
  }

  if (liveSummary.type != plannedProduct.type) {
    throw new Error(
      `${IN_APP_PURCHASES_LABEL}.${productId}.type is ${plannedProduct.type}, but App Store Connect has ${liveSummary.type}. Apple cannot change the type of a product; use a new product ID.`,
    );
  }

  const [localizationsByLocale, livePrice] = await Promise.all([
    listLiveLocalizations(client, liveSummary.id),
    getLivePrice(client, liveSummary.id, plannedProduct.price.territory),
  ]);

  return {
    id: liveSummary.id,
    referenceName: liveSummary.referenceName,
    localizationsByLocale,
    livePrice,
  };
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v2-inapppurchases-_id_-inapppurchaselocalizations */
async function listLiveLocalizations(
  client: AppleRequestClient,
  inAppPurchaseId: string,
): Promise<Map<string, AppleResource>> {
  const liveLocalizations = await listAllAppleResources(
    client,
    `${APPLE_API_V2}/inAppPurchases/${inAppPurchaseId}/inAppPurchaseLocalizations?fields[inAppPurchaseLocalizations]=name,locale,description&limit=${LIST_PAGE_SIZE}`,
  );

  return mapByAttribute(liveLocalizations, 'locale');
}

/**
 * The customer price in force today in the territory, or null when the product has none.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v2-inapppurchases-_id_-iappriceschedule
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-inapppurchasepriceschedules-_id_-manualprices
 */
async function getLivePrice(
  client: AppleRequestClient,
  inAppPurchaseId: string,
  territory: string,
): Promise<string | null> {
  const priceSchedule = await findAppleResource(
    client,
    `${APPLE_API_V2}/inAppPurchases/${inAppPurchaseId}/iapPriceSchedule`,
  );

  if (priceSchedule == null) {
    return null;
  }

  const today = getTodayDate();
  const pricesPages = await listAllApplePages(
    client,
    `/inAppPurchasePriceSchedules/${priceSchedule.id}/manualPrices?filter[territory]=${encodeURIComponent(territory)}&include=inAppPurchasePricePoint&fields[inAppPurchasePricePoints]=customerPrice&limit=${LIST_PAGE_SIZE}`,
  );

  for (const pricesPage of pricesPages) {
    const currentPrice = listDocumentResources(pricesPage).find(
      function isCurrentPrice(priceFields) {
        return priceRules.isInForce(priceFields, today);
      },
    );

    if (currentPrice != null) {
      return findIncludedCustomerPrice({
        document: pricesPage,
        priceResource: currentPrice,
        relationshipName: 'inAppPurchasePricePoint',
        pricePointType: 'inAppPurchasePricePoints',
      });
    }
  }

  return null;
}
