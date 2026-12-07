// App Store in-app purchases that launch keeps in line with launch.config.ts: per
// product ID, the type, reference name, localizations, and one base price. Launch
// creates a missing product, updates its name and localizations, and sets its price
// schedule from the base territory. It never deletes a product or a localization.

import {
  findIncludedResource,
  isMissingResource,
  pickAttribute,
  pickCreatedResource,
  pickRelationshipId,
  pickResources,
  pickSingleResource,
  type AppleDocument,
  type AppleReleaseClient,
} from '#src/apple/client';
import type { LaunchSettings } from '#src/settings/launch-settings';
import type {
  StoreAccess,
  StoreChange,
  StoreSurface,
  SurfacePlan,
} from '#src/store-sync/store-surface';
import {
  pickFields,
  pickString,
  requireFields,
  requireString,
  requireStringFields,
} from '#src/unknown-fields';

const IN_APP_PURCHASES_LABEL = 'ios.inAppPurchases';
const PRODUCT_FIELDS = ['type', 'referenceName', 'localizations', 'price'] as const;
const LOCALIZATION_FIELDS = ['name', 'description'] as const;
const PRICE_FIELDS = ['territory', 'amount'] as const;
const IN_APP_PURCHASE_TYPES = [
  'CONSUMABLE',
  'NON_CONSUMABLE',
  'NON_RENEWING_SUBSCRIPTION',
] as const;

/** The in-app purchase endpoints that create and read products live under /v2. */
const APPLE_API_V2 = 'https://api.appstoreconnect.apple.com/v2';

/** The product and localization list endpoints allow at most 200 per page. */
const LIST_PAGE_SIZE = 200;

/** The price point list allows at most 8000 per page, enough for every tier of one territory. */
const PRICE_POINTS_PAGE_SIZE = 8000;

/** The local id that links the new price to its schedule inside one request. */
const NEW_PRICE_LOCAL_ID = '${basePrice}';

const DIGITS = '0123456789';

/** @see https://developer.apple.com/documentation/appstoreconnectapi/inapppurchasetype */
export type InAppPurchaseType = (typeof IN_APP_PURCHASE_TYPES)[number];

/** The name and description buyers see in one locale. */
export interface InAppPurchaseLocalization {
  name: string;
  description: string;
}

/** A base price such as { territory: 'USA', amount: '0.99' }; Apple sets equal prices elsewhere. */
export interface InAppPurchasePrice {
  territory: string;
  amount: string;
}

export interface AppleInAppPurchase {
  type: InAppPurchaseType;
  referenceName: string;
  localizations: Record<string, InAppPurchaseLocalization>;
  price: InAppPurchasePrice;
}

/** In-app purchases per product ID. */
export type AppleInAppPurchases = Record<string, AppleInAppPurchase>;

interface LiveLocalization {
  id: string;
  name: string | null;
  description: string | null;
}

/** A product App Store Connect already has. livePrice is null when it has no price yet. */
interface LiveInAppPurchase {
  id: string;
  referenceName: string | null;
  localizationsByLocale: Map<string, LiveLocalization>;
  livePrice: string | null;
}

/** What one product needs: liveProduct is null when App Store Connect does not have it yet. */
interface InAppPurchaseUpsert {
  productId: string;
  liveProduct: LiveInAppPurchase | null;
  plannedProduct: AppleInAppPurchase;
  changes: StoreChange[];
  changedLocales: string[];
}

export function parseAppleInAppPurchases(candidate: unknown): AppleInAppPurchases | null {
  const isMissing = candidate == null;

  if (isMissing) {
    return null;
  }

  const productsById = requireFields(candidate, IN_APP_PURCHASES_LABEL);
  const inAppPurchases: AppleInAppPurchases = {};

  for (const [productId, productCandidate] of Object.entries(productsById)) {
    inAppPurchases[productId] = parseInAppPurchase(
      productCandidate,
      `${IN_APP_PURCHASES_LABEL}.${productId}`,
    );
  }

  return inAppPurchases;
}

function parseInAppPurchase(candidate: unknown, label: string): AppleInAppPurchase {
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

  const type = requireInAppPurchaseType(productFields, `${label}.type`);
  const referenceName = requireString(productFields, 'referenceName', `${label}.referenceName`);
  const localizationsLabel = `${label}.localizations`;
  const localizationsByLocale = requireFields(productFields['localizations'], localizationsLabel);
  const localizations: Record<string, InAppPurchaseLocalization> = {};

  for (const [locale, localizationCandidate] of Object.entries(localizationsByLocale)) {
    const localizationLabel = `${localizationsLabel}.${locale}`;
    const localizationFields = requireStringFields(
      localizationCandidate,
      LOCALIZATION_FIELDS,
      localizationLabel,
    );

    localizations[locale] = {
      name: requireString(localizationFields, 'name', `${localizationLabel}.name`),
      description: requireString(
        localizationFields,
        'description',
        `${localizationLabel}.description`,
      ),
    };
  }

  const priceLabel = `${label}.price`;
  const priceFields = requireStringFields(productFields['price'], PRICE_FIELDS, priceLabel);
  const price = {
    territory: requireString(priceFields, 'territory', `${priceLabel}.territory`),
    amount: requireString(priceFields, 'amount', `${priceLabel}.amount`),
  };
  const isAmountValid = isPriceAmount(price.amount);

  if (!isAmountValid) {
    throw new Error(`${priceLabel}.amount must be a number such as 0.99, not ${price.amount}.`);
  }

  return { type, referenceName, localizations, price };
}

function requireInAppPurchaseType(
  productFields: Record<string, unknown>,
  label: string,
): InAppPurchaseType {
  const typeName = requireString(productFields, 'type', label);
  const knownType = IN_APP_PURCHASE_TYPES.find(function isNamedType(inAppPurchaseType) {
    return inAppPurchaseType == typeName;
  });
  const isUnknownType = knownType == null;

  if (isUnknownType) {
    throw new Error(`${label} must be one of ${IN_APP_PURCHASE_TYPES.join(', ')}.`);
  }

  return knownType;
}

/** True for digits with at most one decimal point, such as 0.99 or 5. */
function isPriceAmount(amount: string): boolean {
  const amountParts = amount.split('.');
  const hasTooManyParts = amountParts.length > 2;

  if (hasTooManyParts) {
    return false;
  }

  return amountParts.every(function isDigitsOnly(amountPart) {
    const hasDigits = amountPart.length > 0;

    return (
      hasDigits &&
      [...amountPart].every(function isDigit(character) {
        return DIGITS.includes(character);
      })
    );
  });
}

export const appleInAppPurchasesSurface: StoreSurface = {
  name: 'in-app purchases',
  store: 'apple',
  planChanges: planAppleInAppPurchases,
};

async function planAppleInAppPurchases(
  settings: LaunchSettings,
  storeAccess: StoreAccess,
): Promise<SurfacePlan | null> {
  const iosApp = settings.ios;
  const hasNoIosApp = iosApp == null;

  if (hasNoIosApp) {
    return null;
  }

  const plannedProducts = iosApp.inAppPurchases;
  const hasNoPlannedProducts = plannedProducts == null;

  if (hasNoPlannedProducts) {
    return null;
  }

  const client = await storeAccess.getAppleClient();
  const appleApp = await client.findApp(iosApp.bundleId);
  const productIds = Object.keys(plannedProducts);
  const liveProductsByProductId = await listLiveProducts(client, appleApp.id, productIds);
  const productUpserts = await Promise.all(
    Object.entries(plannedProducts).map(async function findProductUpsert([
      productId,
      plannedProduct,
    ]) {
      const liveProduct = await getLiveInAppPurchase(
        client,
        liveProductsByProductId.get(productId),
        productId,
        plannedProduct,
      );

      return listProductChanges(productId, liveProduct, plannedProduct);
    }),
  );
  const filteringChangedProducts = productUpserts.filter(function isChangedProduct(productUpsert) {
    return productUpsert.changes.length > 0;
  });
  const changes = filteringChangedProducts.flatMap(function pickChanges(productUpsert) {
    return productUpsert.changes;
  });

  async function applyChanges(): Promise<void> {
    for (const productUpsert of filteringChangedProducts) {
      // biome-ignore lint/performance/noAwaitInLoops: one product at a time, so a failure stops at a known product.
      await saveInAppPurchase(client, appleApp.id, productUpsert);
    }
  }

  return {
    surface: appleInAppPurchasesSurface.name,
    store: appleInAppPurchasesSurface.store,
    changes,
    manualBlockers: [],
    applyChanges,
  };
}

interface LiveProductSummary {
  id: string;
  referenceName: string | null;
  type: string | null;
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-inapppurchasesv2 */
async function listLiveProducts(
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
    const hasProductId = productId != null;

    if (hasProductId) {
      liveProductsByProductId.set(productId, {
        id: liveProduct.id,
        referenceName: pickAttribute(liveProduct, 'name'),
        type: pickAttribute(liveProduct, 'inAppPurchaseType'),
      });
    }
  }

  return liveProductsByProductId;
}

async function getLiveInAppPurchase(
  client: AppleReleaseClient,
  liveSummary: LiveProductSummary | undefined,
  productId: string,
  plannedProduct: AppleInAppPurchase,
): Promise<LiveInAppPurchase | null> {
  const isNewProduct = liveSummary == null;

  if (isNewProduct) {
    return null;
  }

  const isTypeChanged = liveSummary.type != plannedProduct.type;

  if (isTypeChanged) {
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
    const hasLocale = locale != null;

    if (hasLocale) {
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
  const hasNoPriceSchedule = priceSchedule == null;

  if (hasNoPriceSchedule) {
    return null;
  }

  const pricesDocument = await client.request(
    'GET',
    `/inAppPurchasePriceSchedules/${priceSchedule.id}/manualPrices?filter[territory]=${encodeURIComponent(territory)}&include=inAppPurchasePricePoint&fields[inAppPurchasePricePoints]=customerPrice&limit=${LIST_PAGE_SIZE}`,
  );
  const today = new Date().toISOString().slice(0, 10);
  const currentPrice = listDocumentResources(pricesDocument).find(
    function isPriceInForce(priceFields) {
      const priceAttributes = pickFields(priceFields['attributes']);
      const startDate = pickDate(priceAttributes, 'startDate');
      const endDate = pickDate(priceAttributes, 'endDate');
      const hasStarted = startDate == null || startDate <= today;
      const hasNotEnded = endDate == null || endDate > today;

      return hasStarted && hasNotEnded;
    },
  );
  const hasNoCurrentPrice = currentPrice == null;

  if (hasNoCurrentPrice) {
    return null;
  }

  const pricePointId = pickRelationshipId(currentPrice, 'inAppPurchasePricePoint');
  const pricePoint = findIncludedResource(pricesDocument, 'inAppPurchasePricePoints', pricePointId);
  const pricePointAttributes = pickFields(pricePoint?.['attributes']);
  const hasNoPricePointAttributes = pricePointAttributes == null;

  if (hasNoPricePointAttributes) {
    return null;
  }

  return pickString(pricePointAttributes, 'customerPrice');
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
    const hasNoSchedule = isMissingResource(error);

    if (hasNoSchedule) {
      return null;
    }

    throw error;
  }
}

function pickDate(attributes: Record<string, unknown> | null, name: string): string | null {
  const hasNoAttributes = attributes == null;

  if (hasNoAttributes) {
    return null;
  }

  return pickString(attributes, name);
}

/** The resources of a list document with their relationships, which AppleResource leaves out. */
function listDocumentResources(document: AppleDocument): Record<string, unknown>[] {
  const listed: unknown = document.data;
  const isResourceList = Array.isArray(listed);

  if (!isResourceList) {
    return [];
  }

  const resourceFieldsList: Record<string, unknown>[] = [];

  for (const candidate of listed) {
    const resourceFields = pickFields(candidate);
    const hasResourceFields = resourceFields != null;

    if (hasResourceFields) {
      resourceFieldsList.push(resourceFields);
    }
  }

  return resourceFieldsList;
}

function listProductChanges(
  productId: string,
  liveProduct: LiveInAppPurchase | null,
  plannedProduct: AppleInAppPurchase,
): InAppPurchaseUpsert {
  const changes: StoreChange[] = [];
  const changedLocales: string[] = [];
  const isNewProduct = liveProduct == null;

  if (isNewProduct) {
    changes.push({ field: `${productId}.type`, live: null, planned: plannedProduct.type });
  }

  const liveReferenceName = liveProduct?.referenceName ?? null;
  const isReferenceNameChanged = liveReferenceName != plannedProduct.referenceName;

  if (isReferenceNameChanged) {
    changes.push({
      field: `${productId}.referenceName`,
      live: liveReferenceName,
      planned: plannedProduct.referenceName,
    });
  }

  for (const [locale, plannedLocalization] of Object.entries(plannedProduct.localizations)) {
    const liveLocalization = liveProduct?.localizationsByLocale.get(locale);
    const liveName = liveLocalization?.name ?? null;
    const liveDescription = liveLocalization?.description ?? null;
    const isNameChanged = liveName != plannedLocalization.name;
    const isDescriptionChanged = liveDescription != plannedLocalization.description;

    if (isNameChanged) {
      changes.push({
        field: `${productId}.${locale}.name`,
        live: liveName,
        planned: plannedLocalization.name,
      });
    }

    if (isDescriptionChanged) {
      changes.push({
        field: `${productId}.${locale}.description`,
        live: liveDescription,
        planned: plannedLocalization.description,
      });
    }

    const isLocalizationChanged = isNameChanged || isDescriptionChanged;

    if (isLocalizationChanged) {
      changedLocales.push(locale);
    }
  }

  const plannedPrice = plannedProduct.price;
  const livePrice = liveProduct?.livePrice ?? null;
  const isPriceChanged = livePrice == null || Number(livePrice) != Number(plannedPrice.amount);

  if (isPriceChanged) {
    let livePriceLabel: string | null = null;
    const hasLivePrice = livePrice != null;

    if (hasLivePrice) {
      livePriceLabel = `${livePrice} ${plannedPrice.territory}`;
    }

    changes.push({
      field: `${productId}.price`,
      live: livePriceLabel,
      planned: `${plannedPrice.amount} ${plannedPrice.territory}`,
    });
  }

  return { productId, liveProduct, plannedProduct, changes, changedLocales };
}

/** The price tier to set, or null when the price did not change. */
async function findChangedPricePointId(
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

  return findPricePointId(
    client,
    inAppPurchaseId,
    productUpsert.productId,
    productUpsert.plannedProduct.price,
  );
}

async function saveInAppPurchase(
  client: AppleReleaseClient,
  appId: string,
  productUpsert: InAppPurchaseUpsert,
): Promise<void> {
  const { liveProduct, plannedProduct } = productUpsert;
  const inAppPurchaseId = await getInAppPurchaseIdToEdit(client, appId, productUpsert);
  // Finds the price tier before other writes, so a price Apple does not offer stops early.
  const pricePointId = await findChangedPricePointId(client, inAppPurchaseId, productUpsert);

  const isExistingProduct = liveProduct != null;
  const isReferenceNameChanged = liveProduct?.referenceName != plannedProduct.referenceName;
  const isRenamed = isExistingProduct && isReferenceNameChanged;

  if (isRenamed) {
    await client.request('PATCH', `${APPLE_API_V2}/inAppPurchases/${inAppPurchaseId}`, {
      data: {
        type: 'inAppPurchases',
        id: inAppPurchaseId,
        attributes: { name: plannedProduct.referenceName },
      },
    });
  }

  for (const locale of productUpsert.changedLocales) {
    const plannedLocalization = plannedProduct.localizations[locale];
    const hasPlannedLocalization = plannedLocalization != null;

    if (hasPlannedLocalization) {
      const liveLocalization = liveProduct?.localizationsByLocale.get(locale) ?? null;

      // biome-ignore lint/performance/noAwaitInLoops: one locale at a time, so a failure stops at a known locale.
      await saveLocalization(
        client,
        inAppPurchaseId,
        locale,
        liveLocalization,
        plannedLocalization,
      );
    }
  }

  const hasPricePoint = pricePointId != null;

  if (hasPricePoint) {
    await setBasePrice(client, inAppPurchaseId, plannedProduct.price.territory, pricePointId);
  }
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/post-v2-inapppurchases */
async function getInAppPurchaseIdToEdit(
  client: AppleReleaseClient,
  appId: string,
  productUpsert: InAppPurchaseUpsert,
): Promise<string> {
  const liveProduct = productUpsert.liveProduct;
  const hasLiveProduct = liveProduct != null;

  if (hasLiveProduct) {
    return liveProduct.id;
  }

  const productDocument = await client.request('POST', `${APPLE_API_V2}/inAppPurchases`, {
    data: {
      type: 'inAppPurchases',
      attributes: {
        name: productUpsert.plannedProduct.referenceName,
        productId: productUpsert.productId,
        inAppPurchaseType: productUpsert.plannedProduct.type,
      },
      relationships: { app: { data: { type: 'apps', id: appId } } },
    },
  });

  return pickCreatedResource(productDocument).id;
}

/**
 * Apple sells at fixed price tiers, so the amount must equal one tier of the territory.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v2-inapppurchases-_id_-pricepoints
 */
async function findPricePointId(
  client: AppleReleaseClient,
  inAppPurchaseId: string,
  productId: string,
  plannedPrice: InAppPurchasePrice,
): Promise<string> {
  const pricePointsDocument = await client.request(
    'GET',
    `${APPLE_API_V2}/inAppPurchases/${inAppPurchaseId}/pricePoints?filter[territory]=${encodeURIComponent(plannedPrice.territory)}&fields[inAppPurchasePricePoints]=customerPrice&limit=${PRICE_POINTS_PAGE_SIZE}`,
  );
  const plannedAmount = Number(plannedPrice.amount);
  const pricePoint = pickResources(pricePointsDocument).find(function isPlannedTier(candidate) {
    const customerPrice = pickAttribute(candidate, 'customerPrice');

    return customerPrice != null && Number(customerPrice) == plannedAmount;
  });
  const hasNoPricePoint = pricePoint == null;

  if (hasNoPricePoint) {
    throw new Error(
      `${IN_APP_PURCHASES_LABEL}.${productId}.price: Apple has no ${plannedPrice.amount} price in ${plannedPrice.territory}. Pick an Apple price tier.`,
    );
  }

  return pricePoint.id;
}

/**
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-inapppurchaselocalizations
 * @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-inapppurchaselocalizations-_id_
 */
async function saveLocalization(
  client: AppleReleaseClient,
  inAppPurchaseId: string,
  locale: string,
  liveLocalization: LiveLocalization | null,
  plannedLocalization: InAppPurchaseLocalization,
): Promise<void> {
  const isNewLocalization = liveLocalization == null;

  if (isNewLocalization) {
    await client.request('POST', '/inAppPurchaseLocalizations', {
      data: {
        type: 'inAppPurchaseLocalizations',
        attributes: {
          locale,
          name: plannedLocalization.name,
          description: plannedLocalization.description,
        },
        relationships: {
          inAppPurchaseV2: { data: { type: 'inAppPurchases', id: inAppPurchaseId } },
        },
      },
    });

    return;
  }

  await client.request('PATCH', `/inAppPurchaseLocalizations/${liveLocalization.id}`, {
    data: {
      type: 'inAppPurchaseLocalizations',
      id: liveLocalization.id,
      attributes: { name: plannedLocalization.name, description: plannedLocalization.description },
    },
  });
}

/**
 * Sets the price from today in the base territory; Apple sets equal prices in the others.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-inapppurchasepriceschedules
 */
async function setBasePrice(
  client: AppleReleaseClient,
  inAppPurchaseId: string,
  territory: string,
  pricePointId: string,
): Promise<void> {
  const inAppPurchaseLink = { data: { type: 'inAppPurchases', id: inAppPurchaseId } };

  await client.request('POST', '/inAppPurchasePriceSchedules', {
    data: {
      type: 'inAppPurchasePriceSchedules',
      relationships: {
        inAppPurchase: inAppPurchaseLink,
        baseTerritory: { data: { type: 'territories', id: territory } },
        manualPrices: { data: [{ type: 'inAppPurchasePrices', id: NEW_PRICE_LOCAL_ID }] },
      },
    },
    included: [
      {
        type: 'inAppPurchasePrices',
        id: NEW_PRICE_LOCAL_ID,
        attributes: { startDate: null },
        relationships: {
          inAppPurchaseV2: inAppPurchaseLink,
          inAppPurchasePricePoint: { data: { type: 'inAppPurchasePricePoints', id: pricePointId } },
        },
      },
    ],
  });
}
