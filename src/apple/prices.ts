// Apple prices: the territory-and-amount price shape that products share, and the
// app's own price, which launch keeps in line with ios.price in launch.config.ts.
// Apple sells at fixed price tiers and sets equal prices in the other territories.

import { findApp } from '#src/apple/apps';
import {
  findIncludedCustomerPrice,
  findIncludedResource,
  listDocumentResources,
  pickAttribute,
  pickListedAttribute,
  pickNextPageUrl,
  pickRelationshipId,
  pickResources,
  pickSingleResource,
} from '#src/apple/documents';
import { isMissingResource, type AppleRequestClient } from '#src/apple/client';
import type { LaunchSettings } from '#src/settings/launch-settings';
import type {
  StoreAccess,
  StoreChange,
  StoreSurface,
  SurfacePlan,
} from '#src/store-sync/store-surface';
import { isPriceAmount, requireString, requireStringFields } from '#src/unknown-fields';

const APP_PRICE_LABEL = 'ios.price';
const PRICE_FIELDS = ['territory', 'amount'] as const;

/** The equalizations endpoint lives under /v3. */
const APPLE_API_V3 = 'https://api.appstoreconnect.apple.com/v3';

/** The app price point, manual price, and equalization lists allow at most 200 per page. */
const LIST_PAGE_SIZE = 200;

/** The local id that links the new price to its schedule inside one request. */
const NEW_PRICE_LOCAL_ID = '${appPrice}';

/** A base price such as { territory: 'USA', amount: '0.99' }; Apple sets equal prices elsewhere. */
export interface ApplePrice {
  territory: string;
  amount: string;
}

/** The price Apple charges in one territory for a given base price. */
export interface EqualizedApplePrice {
  territory: string;
  currency: string | null;
  customerPrice: string;
}

export function parseApplePrice(candidate: unknown, label: string): ApplePrice {
  const priceFields = requireStringFields(candidate, PRICE_FIELDS, label);
  const price = {
    territory: requireString(priceFields, 'territory', `${label}.territory`),
    amount: requireString(priceFields, 'amount', `${label}.amount`),
  };

  if (!isPriceAmount(price.amount)) {
    throw new Error(`${label}.amount must be a number such as 0.99, not ${price.amount}.`);
  }

  return price;
}

export function parseAppleAppPrice(candidate: unknown): ApplePrice | null {
  if (candidate == null) {
    return null;
  }

  return parseApplePrice(candidate, APP_PRICE_LABEL);
}

export const appleAppPriceSurface: StoreSurface = {
  name: 'app price',
  store: 'apple',
  planChanges: planAppleAppPrice,
};

async function planAppleAppPrice(
  settings: LaunchSettings,
  storeAccess: StoreAccess,
): Promise<SurfacePlan | null> {
  const iosApp = settings.ios;

  if (iosApp == null) {
    return null;
  }

  const plannedPrice = iosApp.price;

  if (plannedPrice == null) {
    return null;
  }

  const client = await storeAccess.getAppleClient();
  const appleApp = await findApp(client, iosApp.bundleId);
  const livePrice = await getLiveAppPrice(client, appleApp.id, plannedPrice.territory);
  const isPriceChanged = livePrice == null || Number(livePrice) != Number(plannedPrice.amount);
  const changes: StoreChange[] = [];
  let pricePointId: string | null = null;

  if (isPriceChanged) {
    // Found before the plan is shown, so a price Apple does not offer stops early.
    pricePointId = await findAppPricePointId(client, appleApp.id, plannedPrice);
    changes.push(createPriceChange(livePrice, plannedPrice));
  }

  const plannedTerritory = plannedPrice.territory;

  async function applyChanges(): Promise<void> {
    const plannedPricePointId = pricePointId;

    if (plannedPricePointId == null) {
      return;
    }

    await setAppPrice({
      client,
      appId: appleApp.id,
      territory: plannedTerritory,
      pricePointId: plannedPricePointId,
    });
  }

  return {
    surface: appleAppPriceSurface.name,
    store: appleAppPriceSurface.store,
    changes,
    manualBlockers: [],
    applyChanges,
  };
}

function createPriceChange(livePrice: string | null, plannedPrice: ApplePrice): StoreChange {
  let livePriceLabel: string | null = null;

  if (livePrice != null) {
    livePriceLabel = `${livePrice} ${plannedPrice.territory}`;
  }

  return {
    field: 'price',
    live: livePriceLabel,
    planned: `${plannedPrice.amount} ${plannedPrice.territory}`,
  };
}

/**
 * The app's customer price in force today in the territory, or null when it has none.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-apppriceschedule
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apppriceschedules-_id_-manualprices
 */
async function getLiveAppPrice(
  client: AppleRequestClient,
  appId: string,
  territory: string,
): Promise<string | null> {
  const priceSchedule = await getAppPriceSchedule(client, appId);

  if (priceSchedule == null) {
    return null;
  }

  const pricesDocument = await client.request(
    'GET',
    `/appPriceSchedules/${priceSchedule.id}/manualPrices?filter[territory]=${encodeURIComponent(territory)}&include=appPricePoint&fields[appPricePoints]=customerPrice&limit=${LIST_PAGE_SIZE}`,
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
    relationshipName: 'appPricePoint',
    pricePointType: 'appPricePoints',
  });
}

async function getAppPriceSchedule(
  client: AppleRequestClient,
  appId: string,
): Promise<{ id: string } | null> {
  try {
    const scheduleDocument = await client.request('GET', `/apps/${appId}/appPriceSchedule`);

    return pickSingleResource(scheduleDocument);
  } catch (error) {
    if (isMissingResource(error)) {
      return null;
    }

    throw error;
  }
}

/**
 * The app price tier that equals the amount in the territory. A territory can have more
 * tiers than one page holds, so this reads page after page until it finds the tier.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-apppricepoints
 */
export async function findAppPricePointId(
  client: AppleRequestClient,
  appId: string,
  plannedPrice: ApplePrice,
): Promise<string> {
  const plannedAmount = Number(plannedPrice.amount);
  let pageUrl: string | null =
    `/apps/${appId}/appPricePoints?filter[territory]=${encodeURIComponent(plannedPrice.territory)}&fields[appPricePoints]=customerPrice&limit=${LIST_PAGE_SIZE}`;

  while (pageUrl != null) {
    // biome-ignore lint/performance/noAwaitInLoops: each page needs the next link from the one before.
    const pricePointsDocument = await client.request('GET', pageUrl);
    const pricePoint = pickResources(pricePointsDocument).find(function isPlannedTier(candidate) {
      const customerPrice = pickAttribute(candidate, 'customerPrice');

      return customerPrice != null && Number(customerPrice) == plannedAmount;
    });

    if (pricePoint != null) {
      return pricePoint.id;
    }

    pageUrl = pickNextPageUrl(pricePointsDocument);
  }

  throw new Error(
    `${APP_PRICE_LABEL}: Apple has no ${plannedPrice.amount} price in ${plannedPrice.territory}. Pick an Apple price tier.`,
  );
}

/**
 * The price Apple charges in every other territory for the given app price tier.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v3-apppricepoints-_id_-equalizations
 */
export async function listEqualizedAppPrices(
  client: AppleRequestClient,
  pricePointId: string,
): Promise<EqualizedApplePrice[]> {
  const equalizedPrices: EqualizedApplePrice[] = [];
  let pageUrl: string | null =
    `${APPLE_API_V3}/appPricePoints/${pricePointId}/equalizations?include=territory&fields[appPricePoints]=customerPrice,territory&fields[territories]=currency&limit=${LIST_PAGE_SIZE}`;

  while (pageUrl != null) {
    // biome-ignore lint/performance/noAwaitInLoops: each page needs the next link from the one before.
    const equalizationsDocument = await client.request('GET', pageUrl);

    for (const pricePointFields of listDocumentResources(equalizationsDocument)) {
      const territory = pickRelationshipId(pricePointFields, 'territory');
      const customerPrice = pickListedAttribute(pricePointFields, 'customerPrice');
      const hasTerritoryPrice = territory != null && customerPrice != null;

      if (hasTerritoryPrice) {
        const territoryFields = findIncludedResource(
          equalizationsDocument,
          'territories',
          territory,
        );
        let currency: string | null = null;

        if (territoryFields != null) {
          currency = pickListedAttribute(territoryFields, 'currency');
        }

        equalizedPrices.push({ territory, currency, customerPrice });
      }
    }

    pageUrl = pickNextPageUrl(equalizationsDocument);
  }

  return equalizedPrices;
}

interface SetAppPriceOptions {
  client: AppleRequestClient;
  appId: string;
  territory: string;
  pricePointId: string;
}

/**
 * Sets the app price from today in the base territory; Apple sets equal prices in the others.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-apppriceschedules
 */
async function setAppPrice({
  client,
  appId,
  territory,
  pricePointId,
}: SetAppPriceOptions): Promise<void> {
  await client.request('POST', '/appPriceSchedules', {
    data: {
      type: 'appPriceSchedules',
      relationships: {
        app: { data: { type: 'apps', id: appId } },
        baseTerritory: { data: { type: 'territories', id: territory } },
        manualPrices: { data: [{ type: 'appPrices', id: NEW_PRICE_LOCAL_ID }] },
      },
    },
    included: [
      {
        type: 'appPrices',
        id: NEW_PRICE_LOCAL_ID,
        attributes: { startDate: null },
        relationships: {
          appPricePoint: { data: { type: 'appPricePoints', id: pricePointId } },
        },
      },
    ],
  });
}
