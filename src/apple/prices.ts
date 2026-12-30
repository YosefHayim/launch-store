// Apple prices: the territory-and-amount price shape that products share, and the
// app's own price, which launch keeps in line with ios.price in launch.config.ts.
// Apple sells at fixed price tiers and sets equal prices in the other territories.

import { findApp } from '#src/apple/apps';
import {
  findIncludedCustomerPrice,
  findIncludedResource,
  listDocumentResources,
  pickListedAttribute,
  pickRelationshipId,
} from '#src/apple/connection/documents';
import {
  type AppleRequestClient,
  findAppleResource,
  listAllApplePages,
  listAllAppleResources,
} from '#src/apple/connection/client';
import { getTodayDate, priceRules } from '#src/apple/price-rules';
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
interface EqualizedApplePrice {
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
  const priceChange = priceRules.findChange(livePrice, plannedPrice);
  const changes: StoreChange[] = [];
  let pricePointId: string | null = null;

  if (priceChange != null) {
    // Found before the plan is shown, so a price Apple does not offer stops early.
    pricePointId = await findAppPricePointId(client, appleApp.id, plannedPrice);
    changes.push({ field: 'price', ...priceChange });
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
  const priceSchedule = await findAppleResource(client, `/apps/${appId}/appPriceSchedule`);

  if (priceSchedule == null) {
    return null;
  }

  const today = getTodayDate();
  const pricesPages = await listAllApplePages(
    client,
    `/appPriceSchedules/${priceSchedule.id}/manualPrices?filter[territory]=${encodeURIComponent(territory)}&include=appPricePoint&fields[appPricePoints]=customerPrice&limit=${LIST_PAGE_SIZE}`,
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
        relationshipName: 'appPricePoint',
        pricePointType: 'appPricePoints',
      });
    }
  }

  return null;
}

/**
 * The app price tier that equals the amount in the territory. A territory can have more
 * tiers than one page holds.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-apppricepoints
 */
export async function findAppPricePointId(
  client: AppleRequestClient,
  appId: string,
  plannedPrice: ApplePrice,
): Promise<string> {
  const pricePoints = await listAllAppleResources(
    client,
    `/apps/${appId}/appPricePoints?filter[territory]=${encodeURIComponent(plannedPrice.territory)}&fields[appPricePoints]=customerPrice&limit=${LIST_PAGE_SIZE}`,
  );

  return priceRules.findTier(pricePoints, plannedPrice, APP_PRICE_LABEL).id;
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
  const equalizationsPages = await listAllApplePages(
    client,
    `${APPLE_API_V3}/appPricePoints/${pricePointId}/equalizations?include=territory&fields[appPricePoints]=customerPrice,territory&fields[territories]=currency&limit=${LIST_PAGE_SIZE}`,
  );

  for (const equalizationsPage of equalizationsPages) {
    for (const pricePointFields of listDocumentResources(equalizationsPage)) {
      const territory = pickRelationshipId(pricePointFields, 'territory');
      const customerPrice = pickListedAttribute(pricePointFields, 'customerPrice');
      const hasTerritoryPrice = territory != null && customerPrice != null;

      if (hasTerritoryPrice) {
        const territoryFields = findIncludedResource(equalizationsPage, 'territories', territory);
        let currency: string | null = null;

        if (territoryFields != null) {
          currency = pickListedAttribute(territoryFields, 'currency');
        }

        equalizedPrices.push({ territory, currency, customerPrice });
      }
    }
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
