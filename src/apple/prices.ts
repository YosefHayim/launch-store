// Apple prices: the territory-and-amount price shape that products share, and the
// app's own price, which launch keeps in line with ios.price in launch.config.ts.
// Apple sells at fixed price tiers and sets equal prices in the other territories.

import {
  findIncludedCustomerPrice,
  findIncludedResource,
  isMissingResource,
  listDocumentResources,
  pickAttribute,
  pickListedAttribute,
  pickNextPageUrl,
  pickRelationshipId,
  pickResources,
  pickSingleResource,
  type AppleReleaseClient,
} from '#src/apple/client';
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
  const isAmountValid = isPriceAmount(price.amount);

  if (!isAmountValid) {
    throw new Error(`${label}.amount must be a number such as 0.99, not ${price.amount}.`);
  }

  return price;
}

export function parseAppleAppPrice(candidate: unknown): ApplePrice | null {
  const isMissing = candidate == null;

  if (isMissing) {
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
  const hasNoIosApp = iosApp == null;

  if (hasNoIosApp) {
    return null;
  }

  const plannedPrice = iosApp.price;
  const hasNoPlannedPrice = plannedPrice == null;

  if (hasNoPlannedPrice) {
    return null;
  }

  const client = await storeAccess.getAppleClient();
  const appleApp = await client.findApp(iosApp.bundleId);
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
    const hasNoPricePoint = plannedPricePointId == null;

    if (hasNoPricePoint) {
      return;
    }

    await setAppPrice(client, appleApp.id, plannedTerritory, plannedPricePointId);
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
  const hasLivePrice = livePrice != null;

  if (hasLivePrice) {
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
  client: AppleReleaseClient,
  appId: string,
  territory: string,
): Promise<string | null> {
  const priceSchedule = await getAppPriceSchedule(client, appId);
  const hasNoPriceSchedule = priceSchedule == null;

  if (hasNoPriceSchedule) {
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
  const hasNoCurrentPrice = currentPrice == null;

  if (hasNoCurrentPrice) {
    return null;
  }

  return findIncludedCustomerPrice(pricesDocument, currentPrice, 'appPricePoint', 'appPricePoints');
}

async function getAppPriceSchedule(
  client: AppleReleaseClient,
  appId: string,
): Promise<{ id: string } | null> {
  try {
    const scheduleDocument = await client.request('GET', `/apps/${appId}/appPriceSchedule`);

    return pickSingleResource(scheduleDocument);
  } catch (error) {
    const hasNoSchedule = isMissingResource(error);

    if (hasNoSchedule) {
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
  client: AppleReleaseClient,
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
    const hasPricePoint = pricePoint != null;

    if (hasPricePoint) {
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
  client: AppleReleaseClient,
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
        const hasTerritoryFields = territoryFields != null;

        if (hasTerritoryFields) {
          currency = pickListedAttribute(territoryFields, 'currency');
        }

        equalizedPrices.push({ territory, currency, customerPrice });
      }
    }

    pageUrl = pickNextPageUrl(equalizationsDocument);
  }

  return equalizedPrices;
}

/**
 * Sets the app price from today in the base territory; Apple sets equal prices in the others.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-apppriceschedules
 */
async function setAppPrice(
  client: AppleReleaseClient,
  appId: string,
  territory: string,
  pricePointId: string,
): Promise<void> {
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
