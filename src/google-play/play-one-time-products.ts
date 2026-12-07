// Google Play one-time products that launch keeps in line with launch.config.ts: per
// product ID, the listing per language and one price. Launch creates a missing product,
// updates its listings, and sets the price of its buy option in every region. It never
// deletes a product or a purchase option.

import type { androidpublisher_v3 } from '@googleapis/androidpublisher';

import { createAndroidPublisher } from '#src/google-play/play-releases';
import type { LaunchSettings } from '#src/settings/launch-settings';
import type {
  StoreAccess,
  StoreChange,
  StoreSurface,
  SurfacePlan,
} from '#src/store-sync/store-surface';
import { requireFields, requireString, requireStringFields } from '#src/unknown-fields';

const ONE_TIME_PRODUCTS_LABEL = 'android.oneTimeProducts';
const PRODUCT_FIELDS = ['listings', 'price'] as const;
const LISTING_FIELDS = ['title', 'description'] as const;
const PRICE_FIELDS = ['currency', 'amount'] as const;

/** The purchase option launch creates for a new product. */
const NEW_BUY_OPTION_ID = 'buy';

/** The list endpoint allows at most 1000 products per page. */
const PRODUCTS_PAGE_SIZE = 1000;

const DIGITS = '0123456789';
const NANOS_DIGITS = 9;

type OneTimeProduct = androidpublisher_v3.Schema$OneTimeProduct;
type PurchaseOption = androidpublisher_v3.Schema$OneTimeProductPurchaseOption;
type Money = androidpublisher_v3.Schema$Money;
type ConvertedPrices = androidpublisher_v3.Schema$ConvertRegionPricesResponse;

export interface OneTimeProductListing {
  title: string;
  description: string;
}

/** A price such as { currency: 'USD', amount: '0.99' }; Play converts it for every region. */
export interface OneTimeProductPrice {
  currency: string;
  amount: string;
}

export interface PlayOneTimeProduct {
  listings: Record<string, OneTimeProductListing>;
  price: OneTimeProductPrice;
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
        pageToken?: string;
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
  const productFields = requireFields(candidate, label);
  const allowedNames: readonly string[] = PRODUCT_FIELDS;
  const filteringUnknownNames = Object.keys(productFields).filter(function isUnknownName(name) {
    return !allowedNames.includes(name);
  });
  const hasUnknownNames = filteringUnknownNames.length > 0;

  if (hasUnknownNames) {
    throw new Error(
      `${label} has unknown fields: ${filteringUnknownNames.join(', ')}. Use ${allowedNames.join(', ')}.`,
    );
  }

  const listingsLabel = `${label}.listings`;
  const listingsByLanguage = requireFields(productFields['listings'], listingsLabel);
  const listings: Record<string, OneTimeProductListing> = {};

  for (const [language, listingCandidate] of Object.entries(listingsByLanguage)) {
    const listingLabel = `${listingsLabel}.${language}`;
    const listingFields = requireStringFields(listingCandidate, LISTING_FIELDS, listingLabel);

    listings[language] = {
      title: requireString(listingFields, 'title', `${listingLabel}.title`),
      description: requireString(listingFields, 'description', `${listingLabel}.description`),
    };
  }

  const priceLabel = `${label}.price`;
  const priceFields = requireStringFields(productFields['price'], PRICE_FIELDS, priceLabel);
  const price = {
    currency: requireString(priceFields, 'currency', `${priceLabel}.currency`),
    amount: requireString(priceFields, 'amount', `${priceLabel}.amount`),
  };

  // Fails now on an amount Play would reject later.
  createMoney(price, priceLabel);

  return { listings, price };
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
          const productsReply = await client.monetization.onetimeproducts.list(productsPage);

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
  let pageToken: string | null = null;

  do {
    const pageRequest: { packageName: string; pageSize: number; pageToken?: string } = {
      packageName,
      pageSize: PRODUCTS_PAGE_SIZE,
    };
    const previousPageToken = pageToken;
    const hasPreviousPageToken = previousPageToken != null;

    if (hasPreviousPageToken) {
      pageRequest.pageToken = previousPageToken;
    }

    // biome-ignore lint/performance/noAwaitInLoops: each page needs the token from the one before.
    const productsPage = await client.monetization.onetimeproducts.list(pageRequest);

    for (const liveProduct of productsPage.data.oneTimeProducts ?? []) {
      const productId = liveProduct.productId;
      const hasProductId = productId != null;

      if (hasProductId) {
        liveProductsById.set(productId, liveProduct);
      }
    }

    pageToken = productsPage.data.nextPageToken ?? null;
  } while (pageToken != null && pageToken.length > 0);

  return liveProductsById;
}

function createProductUpsert(
  productId: string,
  liveProduct: OneTimeProduct | null,
  plannedProduct: PlayOneTimeProduct,
): ProductUpsert {
  const changes: StoreChange[] = [];
  const liveListings = liveProduct?.listings ?? [];

  for (const [language, plannedListing] of Object.entries(plannedProduct.listings)) {
    const liveListing = liveListings.find(function isSameLanguage(listing) {
      return listing.languageCode == language;
    });

    for (const fieldName of LISTING_FIELDS) {
      const liveField = liveListing?.[fieldName] ?? null;
      const plannedField = plannedListing[fieldName];
      const isFieldChanged = liveField != plannedField;

      if (isFieldChanged) {
        changes.push({
          field: `${productId}.${language}.${fieldName}`,
          live: liveField,
          planned: plannedField,
        });
      }
    }
  }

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
      regionsVersion: requireRegionsVersion(liveProduct?.regionsVersion?.version, productId),
    };
  }

  const priceConversion = await client.monetization.convertRegionPrices({
    packageName,
    requestBody: { price: createMoney(plannedProduct.price, productId) },
  });

  return {
    purchaseOptionList: setBuyOptionPrice(livePurchaseOptionList, priceConversion.data, productId),
    regionsVersion: requireRegionsVersion(priceConversion.data.regionVersion?.version, productId),
  };
}

function requireRegionsVersion(version: string | null | undefined, productId: string): string {
  const hasNoVersion = version == null;

  if (hasNoVersion) {
    throw new Error(`Play returned no regions version for one-time product ${productId}.`);
  }

  return version;
}

/** Keeps the live languages launch.config.ts does not list. */
function mergeListings(
  liveListings: androidpublisher_v3.Schema$OneTimeProductListing[],
  plannedListings: Record<string, OneTimeProductListing>,
): androidpublisher_v3.Schema$OneTimeProductListing[] {
  const filteringUnplannedListings = liveListings.filter(function isUnplannedLanguage(listing) {
    const languageCode = listing.languageCode ?? '';

    return !Object.hasOwn(plannedListings, languageCode);
  });
  const listedPlannedListings = Object.entries(plannedListings).map(function createListing([
    languageCode,
    plannedListing,
  ]) {
    return {
      languageCode,
      title: plannedListing.title,
      description: plannedListing.description,
    };
  });

  return [...filteringUnplannedListings, ...listedPlannedListings];
}

/** Prices the buy option in every region Play offers, adding the option when it is missing. */
function setBuyOptionPrice(
  livePurchaseOptionList: PurchaseOption[],
  convertedPrices: ConvertedPrices,
  productId: string,
): PurchaseOption[] {
  const convertedRegionalPrices: androidpublisher_v3.Schema$OneTimeProductPurchaseOptionRegionalPricingAndAvailabilityConfig[] =
    [];

  for (const regionPrice of Object.values(convertedPrices.convertedRegionPrices ?? {})) {
    const regionCode = regionPrice.regionCode;
    const price = regionPrice.price;
    const hasRegionPrice = regionCode != null && price != null;

    if (hasRegionPrice) {
      convertedRegionalPrices.push({ regionCode, price, availability: 'AVAILABLE' });
    }
  }

  const usdPrice = convertedPrices.convertedOtherRegionsPrice?.usdPrice;
  const eurPrice = convertedPrices.convertedOtherRegionsPrice?.eurPrice;
  const hasOtherRegionsPrice = usdPrice != null && eurPrice != null;

  if (!hasOtherRegionsPrice) {
    throw new Error(`Play returned no price for new regions for one-time product ${productId}.`);
  }

  const newRegionsPricing = { usdPrice, eurPrice, availability: 'AVAILABLE' };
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

/** Turns an amount such as "0.99" into Play's Money: whole units plus billionths. */
function createMoney(price: OneTimeProductPrice, label: string): Money {
  const amountParts = price.amount.split('.');
  const wholeUnits = amountParts[0] ?? '';
  const fraction = amountParts[1] ?? '';
  const isAmount =
    amountParts.length <= 2 && amountParts.every(hasOnlyDigits) && fraction.length <= NANOS_DIGITS;

  if (!isAmount) {
    throw new Error(`${label}.amount must be a number such as 0.99, not ${price.amount}.`);
  }

  return {
    currencyCode: price.currency,
    units: String(Number(wholeUnits)),
    nanos: Number(fraction.padEnd(NANOS_DIGITS, '0')),
  };
}

function hasOnlyDigits(candidate: string): boolean {
  const hasCharacters = candidate.length > 0;

  return (
    hasCharacters &&
    [...candidate].every(function isDigit(character) {
      return DIGITS.includes(character);
    })
  );
}

/** Shows Money the way people write prices, such as "0.99 USD". */
function describeMoney(money: Money): string {
  let fraction = String(money.nanos ?? 0).padStart(NANOS_DIGITS, '0');

  while (fraction.length > 2 && fraction.endsWith('0')) {
    fraction = fraction.slice(0, -1);
  }

  return `${money.units ?? '0'}.${fraction} ${money.currencyCode ?? ''}`.trim();
}
