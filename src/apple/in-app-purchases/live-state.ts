import { APPLE_API_V2, isMissingResource, type AppleReleaseClient } from '#src/apple/client';
import {
  findIncludedCustomerPrice,
  listDocumentResources,
  pickAttribute,
  pickListedAttribute,
  pickResources,
  pickSingleResource,
} from '#src/apple/documents';
import {
  type AppleInAppPurchase,
  IN_APP_PURCHASES_LABEL,
} from '#src/apple/in-app-purchases/settings';

/** The product and localization list endpoints allow at most 200 per page. */
const LIST_PAGE_SIZE = 200;

export interface LiveLocalization {
  id: string;
  name: string | null;
  description: string | null;
}

/** A product App Store Connect already has. livePrice is null when it has no price yet. */
export interface LiveInAppPurchase {
  id: string;
  referenceName: string | null;
  localizationsByLocale: Map<string, LiveLocalization>;
  livePrice: string | null;
}

interface LiveProductSummary {
  id: string;
  referenceName: string | null;
  type: string | null;
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-inapppurchasesv2 */
export async function listLiveProducts(
  client: AppleReleaseClient,
  appId: string,
  productIds: string[],
): Promise<Map<string, LiveProductSummary>> {
  const encodedProductIds = productIds.map(function encodeProductId(productId) {
    return encodeURIComponent(productId);
  });
  const productsDocument = await client.request(
    'GET',
    `/apps/${appId}/inAppPurchasesV2?filter[productId]=${encodedProductIds.join(',')}&fields[inAppPurchases]=name,productId,inAppPurchaseType&limit=${LIST_PAGE_SIZE}`,
  );
  const liveProductsByProductId = new Map<string, LiveProductSummary>();

  for (const liveProduct of pickResources(productsDocument)) {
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
  client: AppleReleaseClient;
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
  client: AppleReleaseClient,
  inAppPurchaseId: string,
): Promise<Map<string, LiveLocalization>> {
  const localizationsDocument = await client.request(
    'GET',
    `${APPLE_API_V2}/inAppPurchases/${inAppPurchaseId}/inAppPurchaseLocalizations?fields[inAppPurchaseLocalizations]=name,locale,description&limit=${LIST_PAGE_SIZE}`,
  );
  const localizationsByLocale = new Map<string, LiveLocalization>();

  for (const liveLocalization of pickResources(localizationsDocument)) {
    const locale = pickAttribute(liveLocalization, 'locale');

    if (locale != null) {
      localizationsByLocale.set(locale, {
        id: liveLocalization.id,
        name: pickAttribute(liveLocalization, 'name'),
        description: pickAttribute(liveLocalization, 'description'),
      });
    }
  }

  return localizationsByLocale;
}

/**
 * The customer price in force today in the territory, or null when the product has none.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v2-inapppurchases-_id_-iappriceschedule
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-inapppurchasepriceschedules-_id_-manualprices
 */
async function getLivePrice(
  client: AppleReleaseClient,
  inAppPurchaseId: string,
  territory: string,
): Promise<string | null> {
  const priceSchedule = await getPriceSchedule(client, inAppPurchaseId);

  if (priceSchedule == null) {
    return null;
  }

  const pricesDocument = await client.request(
    'GET',
    `/inAppPurchasePriceSchedules/${priceSchedule.id}/manualPrices?filter[territory]=${encodeURIComponent(territory)}&include=inAppPurchasePricePoint&fields[inAppPurchasePricePoints]=customerPrice&limit=${LIST_PAGE_SIZE}`,
  );
  const today = new Date().toISOString().slice(0, 10);
  const currentPrice = listDocumentResources(pricesDocument).find(
    function isPriceInForce(priceFields) {
      const startDate = pickListedAttribute(priceFields, 'startDate');
      const endDate = pickListedAttribute(priceFields, 'endDate');
      const hasStarted = startDate == null || startDate <= today;
      const hasNotEnded = endDate == null || endDate > today;

      return hasStarted && hasNotEnded;
    },
  );

  if (currentPrice == null) {
    return null;
  }

  return findIncludedCustomerPrice({
    document: pricesDocument,
    priceResource: currentPrice,
    relationshipName: 'inAppPurchasePricePoint',
    pricePointType: 'inAppPurchasePricePoints',
  });
}

async function getPriceSchedule(
  client: AppleReleaseClient,
  inAppPurchaseId: string,
): Promise<{ id: string } | null> {
  try {
    const scheduleDocument = await client.request(
      'GET',
      `${APPLE_API_V2}/inAppPurchases/${inAppPurchaseId}/iapPriceSchedule`,
    );

    return pickSingleResource(scheduleDocument);
  } catch (error) {
    if (isMissingResource(error)) {
      return null;
    }

    throw error;
  }
}
