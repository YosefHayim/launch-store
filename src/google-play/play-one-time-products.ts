// Google Play one-time products that launch keeps in line with launch.config.ts: per
// product ID, the listing per language and one price. Launch creates a missing product,
// updates its listings, and sets the price of its buy option in every region. It never
// deletes a product or a purchase option.

import type { androidpublisher_v3 } from '@googleapis/androidpublisher';

import {
  createMoney,
  describeMoney,
  listConvertedRegionPrices,
  listListingChanges,
  mergeListings,
  parsePlayListings,
  parsePlayPrice,
  type PlayProductListing,
  listEveryPage,
  PLAY_PAGE_SIZE,
  type PlayPrice,
  requireOtherRegionsPrice,
  requireRegionsVersion,
} from '#src/google-play/play-catalog';
import { createAndroidPublisher } from '#src/google-play/play-releases';
import type { LaunchSettings } from '#src/settings/launch-settings';
import type {
  StoreAccess,
  StoreChange,
  StoreSurface,
  SurfacePlan,
} from '#src/store-sync/store-surface';
import { requireFields, requireKnownFields } from '#src/unknown-fields';

const ONE_TIME_PRODUCTS_LABEL = 'android.oneTimeProducts';
const PRODUCT_FIELDS = ['listings', 'price'] as const;

/** The purchase option launch creates for a new product. */
const NEW_BUY_OPTION_ID = 'buy';

type OneTimeProduct = androidpublisher_v3.Schema$OneTimeProduct;
type PurchaseOption = androidpublisher_v3.Schema$OneTimeProductPurchaseOption;
type Money = androidpublisher_v3.Schema$Money;
type ConvertedPrices = androidpublisher_v3.Schema$ConvertRegionPricesResponse;

export interface PlayOneTimeProduct {
  listings: Record<string, PlayProductListing>;
  price: PlayPrice;
}

/** One-time products per product ID. */
export type PlayOneTimeProducts = Record<string, PlayOneTimeProduct>;

export interface PlayOneTimeProductsClient {
  monetization: {
    onetimeproducts: {
      /** @see https://developers.google.com/android-publisher/api-ref/rest/v3/monetization.onetimeproducts/list */
      list(productsPage: {
        packageName: string;
        pageSize: number;
        pageToken: string | undefined;
      }): Promise<{ data: androidpublisher_v3.Schema$ListOneTimeProductsResponse }>;

      /** @see https://developers.google.com/android-publisher/api-ref/rest/v3/monetization.onetimeproducts/patch */
      patch(productUpsert: {
        packageName: string;
        productId: string;
        allowMissing: boolean;
        'regionsVersion.version': string;
        updateMask: string;
        requestBody: OneTimeProduct;
      }): Promise<unknown>;

      purchaseOptions: {
        /** @see https://developers.google.com/android-publisher/api-ref/rest/v3/monetization.onetimeproducts.purchaseOptions/batchUpdateStates */
        batchUpdateStates(optionActivations: {
          packageName: string;
          productId: string;
          requestBody: androidpublisher_v3.Schema$BatchUpdatePurchaseOptionStatesRequest;
        }): Promise<unknown>;
      };
    };

    /** @see https://developers.google.com/android-publisher/api-ref/rest/v3/monetization/convertRegionPrices */
    convertRegionPrices(priceConversion: {
      packageName: string;
      requestBody: { price: Money };
    }): Promise<{ data: ConvertedPrices }>;
  };
}

/** What one product needs: liveProduct is null when Play does not have it yet. */
interface ProductUpsert {
  productId: string;
  liveProduct: OneTimeProduct | null;
  plannedProduct: PlayOneTimeProduct;
  changes: StoreChange[];
  isPriceChanged: boolean;
}

export function parsePlayOneTimeProducts(candidate: unknown): PlayOneTimeProducts | null {
  const isMissing = candidate == null;

  if (isMissing) {
    return null;
  }

  const productsById = requireFields(candidate, ONE_TIME_PRODUCTS_LABEL);
  const oneTimeProducts: PlayOneTimeProducts = {};

  for (const [productId, productCandidate] of Object.entries(productsById)) {
    oneTimeProducts[productId] = parseOneTimeProduct(
      productCandidate,
      `${ONE_TIME_PRODUCTS_LABEL}.${productId}`,
    );
  }

  return oneTimeProducts;
}

function parseOneTimeProduct(candidate: unknown, label: string): PlayOneTimeProduct {
  const productFields = requireKnownFields(candidate, PRODUCT_FIELDS, label);

  return {
    listings: parsePlayListings(productFields['listings'], `${label}.listings`),
    price: parsePlayPrice(productFields['price'], `${label}.price`),
  };
}

export function createPlayOneTimeProductsClient(
  serviceAccountKey: string,
): PlayOneTimeProductsClient {
  const client = createAndroidPublisher(serviceAccountKey);

  // Adapt overloaded SDK methods to the one call shape this CLI uses.
  return {
    monetization: {
      onetimeproducts: {
        async list(productsPage) {
          const productsRequest: androidpublisher_v3.Params$Resource$Monetization$Onetimeproducts$List =
            { packageName: productsPage.packageName, pageSize: productsPage.pageSize };
          const pageToken = productsPage.pageToken;
          const hasPageToken = pageToken != null;

          if (hasPageToken) {
            productsRequest.pageToken = pageToken;
          }

          const productsReply = await client.monetization.onetimeproducts.list(productsRequest);

          return { data: productsReply.data };
        },
        async patch(productUpsert) {
          await client.monetization.onetimeproducts.patch(productUpsert);
        },
        purchaseOptions: {
          async batchUpdateStates(optionActivations) {
            await client.monetization.onetimeproducts.purchaseOptions.batchUpdateStates(
              optionActivations,
            );
          },
        },
      },
      async convertRegionPrices(priceConversion) {
        const conversionReply = await client.monetization.convertRegionPrices(priceConversion);

        return { data: conversionReply.data };
      },
    },
  };
}

export const playOneTimeProductsSurface: StoreSurface = {
  name: 'one-time products',
  store: 'google',
  planChanges: planPlayOneTimeProducts,
};

async function planPlayOneTimeProducts(
  settings: LaunchSettings,
  storeAccess: StoreAccess,
): Promise<SurfacePlan | null> {
  const androidApp = settings.android;
  const hasNoAndroidApp = androidApp == null;

  if (hasNoAndroidApp) {
    return null;
  }

  const plannedProducts = androidApp.oneTimeProducts;
  const hasNoPlannedProducts = plannedProducts == null;

  if (hasNoPlannedProducts) {
    return null;
  }

  const packageName = androidApp.packageName;
  const client = await storeAccess.getPlayOneTimeProductsClient(packageName);
  const liveProductsById = await listLiveProducts(client, packageName);
  const productUpserts = Object.entries(plannedProducts).map(function findProductUpsert([
    productId,
    plannedProduct,
  ]) {
    const liveProduct = liveProductsById.get(productId) ?? null;

    return createProductUpsert(productId, liveProduct, plannedProduct);
  });
  const filteringChangedUpserts = productUpserts.filter(function isProductChanged(productUpsert) {
    return productUpsert.changes.length > 0;
  });

  async function applyChanges(): Promise<void> {
    for (const productUpsert of filteringChangedUpserts) {
      // biome-ignore lint/performance/noAwaitInLoops: one product at a time, so a failure stops at a known product.
      await saveProduct(client, packageName, productUpsert);
    }
  }

  return {
    surface: playOneTimeProductsSurface.name,
    store: playOneTimeProductsSurface.store,
    changes: filteringChangedUpserts.flatMap(function pickChanges(productUpsert) {
      return productUpsert.changes;
    }),
    manualBlockers: [],
    applyChanges,
  };
}

async function listLiveProducts(
  client: PlayOneTimeProductsClient,
  packageName: string,
): Promise<Map<string, OneTimeProduct>> {
  const liveProductsById = new Map<string, OneTimeProduct>();

  await listEveryPage(async function listProductsPage(pageToken) {
    const productsPage = await client.monetization.onetimeproducts.list({
      packageName,
      pageSize: PLAY_PAGE_SIZE,
      pageToken,
    });

    for (const liveProduct of productsPage.data.oneTimeProducts ?? []) {
      const productId = liveProduct.productId;
      const hasProductId = productId != null;

      if (hasProductId) {
        liveProductsById.set(productId, liveProduct);
      }
    }

    return productsPage.data.nextPageToken;
  });

  return liveProductsById;
}

function createProductUpsert(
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
  const hasLivePrice = livePrice != null;

  if (!hasLivePrice) {
    return null;
  }

  return describeMoney(livePrice);
}

function findBuyOption(purchaseOptions: PurchaseOption[]): PurchaseOption | null {
  const buyOption = purchaseOptions.find(function isBuyOption(purchaseOption) {
    return purchaseOption.buyOption != null;
  });

  return buyOption ?? null;
}

async function saveProduct(
  client: PlayOneTimeProductsClient,
  packageName: string,
  productUpsert: ProductUpsert,
): Promise<void> {
  const { productId, liveProduct, plannedProduct } = productUpsert;
  const purchaseOptionPricing = await findPurchaseOptionPricing(client, packageName, productUpsert);
  const productToSave: OneTimeProduct = {
    packageName,
    productId,
    listings: mergeListings(liveProduct?.listings ?? [], plannedProduct.listings),
    purchaseOptions: purchaseOptionPricing.purchaseOptionList,
  };

  await client.monetization.onetimeproducts.patch({
    packageName,
    productId,
    allowMissing: true,
    'regionsVersion.version': purchaseOptionPricing.regionsVersion,
    updateMask: 'listings,purchaseOptions',
    requestBody: productToSave,
  });

  const isNewProduct = liveProduct == null;

  if (isNewProduct) {
    await activateNewBuyOption(client, packageName, productId);
  }
}

/** The purchase options to save and the regions version their prices belong to. */
interface PurchaseOptionPricing {
  purchaseOptionList: PurchaseOption[];
  regionsVersion: string;
}

/** Converts the planned price for every region when it changed; otherwise keeps the live prices. */
async function findPurchaseOptionPricing(
  client: PlayOneTimeProductsClient,
  packageName: string,
  productUpsert: ProductUpsert,
): Promise<PurchaseOptionPricing> {
  const { productId, liveProduct, plannedProduct } = productUpsert;
  const livePurchaseOptionList = liveProduct?.purchaseOptions ?? [];

  if (!productUpsert.isPriceChanged) {
    return {
      purchaseOptionList: livePurchaseOptionList,
      regionsVersion: requireRegionsVersion(
        liveProduct?.regionsVersion?.version,
        `one-time product ${productId}`,
      ),
    };
  }

  const priceConversion = await client.monetization.convertRegionPrices({
    packageName,
    requestBody: { price: createMoney(plannedProduct.price, productId) },
  });

  return {
    purchaseOptionList: setBuyOptionPrice(livePurchaseOptionList, priceConversion.data, productId),
    regionsVersion: requireRegionsVersion(
      priceConversion.data.regionVersion?.version,
      `one-time product ${productId}`,
    ),
  };
}

/** Prices the buy option in every region Play offers, adding the option when it is missing. */
function setBuyOptionPrice(
  livePurchaseOptionList: PurchaseOption[],
  convertedPrices: ConvertedPrices,
  productId: string,
): PurchaseOption[] {
  const convertedRegionalPrices = listConvertedRegionPrices(convertedPrices).map(
    function makeRegionAvailable(convertedRegionPrice) {
      return { ...convertedRegionPrice, availability: 'AVAILABLE' };
    },
  );
  const otherRegionsPrice = requireOtherRegionsPrice(
    convertedPrices,
    `one-time product ${productId}`,
  );
  const newRegionsPricing = { ...otherRegionsPrice, availability: 'AVAILABLE' };
  const liveBuyOption = findBuyOption(livePurchaseOptionList);
  const hasNoLiveBuyOption = liveBuyOption == null;

  if (hasNoLiveBuyOption) {
    const newBuyOption = {
      purchaseOptionId: NEW_BUY_OPTION_ID,
      buyOption: { legacyCompatible: true },
      regionalPricingAndAvailabilityConfigs: convertedRegionalPrices,
      newRegionsConfig: newRegionsPricing,
    };

    return [...livePurchaseOptionList, newBuyOption];
  }

  return livePurchaseOptionList.map(function setPriceOnBuyOption(purchaseOption) {
    const isLiveBuyOption = purchaseOption == liveBuyOption;

    if (!isLiveBuyOption) {
      return purchaseOption;
    }

    return {
      ...purchaseOption,
      regionalPricingAndAvailabilityConfigs: convertedRegionalPrices,
      newRegionsConfig: newRegionsPricing,
    };
  });
}

/** A new purchase option starts as a draft; activating it puts it on sale. */
async function activateNewBuyOption(
  client: PlayOneTimeProductsClient,
  packageName: string,
  productId: string,
): Promise<void> {
  await client.monetization.onetimeproducts.purchaseOptions.batchUpdateStates({
    packageName,
    productId,
    requestBody: {
      requests: [
        {
          activatePurchaseOptionRequest: {
            packageName,
            productId,
            purchaseOptionId: NEW_BUY_OPTION_ID,
          },
        },
      ],
    },
  });
}
