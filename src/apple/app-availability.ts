// App Store countries that launch keeps in line with ios.countries in launch.config.ts.
// The list is the full set: the app goes on sale in each listed territory, off sale in
// every other one, and stays off sale in territories Apple adds later.

import {
  isMissingResource,
  listDocumentResources,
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
import { pickFields, pickString, requireStringList } from '#src/unknown-fields';

const APPLE_COUNTRIES_LABEL = 'ios.countries';

/** The app availability endpoints live under /v2. */
const APPLE_API_V2 = 'https://api.appstoreconnect.apple.com/v2';

/** The territory and territory availability lists allow at most 200 per page. */
const LIST_PAGE_SIZE = 200;

const ON_SALE = 'on sale';
const OFF_SALE = 'off sale';

/** Whether the app is on sale in one territory, with the id Apple uses to change it. */
interface TerritoryAvailability {
  id: string;
  territory: string;
  isOnSale: boolean;
}

/** Territory codes such as USA or GBR, as App Store Connect names them. */
export function parseAppleCountries(candidate: unknown): string[] | null {
  const isMissing = candidate == null;

  if (isMissing) {
    return null;
  }

  return requireStringList(candidate, APPLE_COUNTRIES_LABEL);
}

export const appleCountriesSurface: StoreSurface = {
  name: 'countries',
  store: 'apple',
  planChanges: planAppleCountries,
};

async function planAppleCountries(
  settings: LaunchSettings,
  storeAccess: StoreAccess,
): Promise<SurfacePlan | null> {
  const iosApp = settings.ios;
  const hasNoIosApp = iosApp == null;

  if (hasNoIosApp) {
    return null;
  }

  const plannedCountries = iosApp.countries;
  const hasNoPlannedCountries = plannedCountries == null;

  if (hasNoPlannedCountries) {
    return null;
  }

  const client = await storeAccess.getAppleClient();
  const appleApp = await client.findApp(iosApp.bundleId);
  const plannedTerritories = new Set(plannedCountries);
  const appAvailabilityId = await findAppAvailabilityId(client, appleApp.id);
  const hasNoAppAvailability = appAvailabilityId == null;

  if (hasNoAppAvailability) {
    return planFirstAppAvailability(client, appleApp.id, plannedTerritories);
  }

  const territoryAvailabilities = await listTerritoryAvailabilities(client, appAvailabilityId);
  requireKnownTerritories(
    plannedTerritories,
    territoryAvailabilities.map(function pickTerritory(territoryAvailability) {
      return territoryAvailability.territory;
    }),
  );
  const changedAvailabilities = territoryAvailabilities.filter(
    function isSaleChanged(territoryAvailability) {
      const isPlannedOnSale = plannedTerritories.has(territoryAvailability.territory);

      return territoryAvailability.isOnSale != isPlannedOnSale;
    },
  );
  const changes = changedAvailabilities.map(function createSaleChange(territoryAvailability) {
    return {
      field: territoryAvailability.territory,
      live: pickSaleLabel(territoryAvailability.isOnSale),
      planned: pickSaleLabel(!territoryAvailability.isOnSale),
    };
  });

  async function applyChanges(): Promise<void> {
    for (const territoryAvailability of changedAvailabilities) {
      // biome-ignore lint/performance/noAwaitInLoops: one territory at a time keeps a failure easy to trace.
      await setTerritoryOnSale(client, territoryAvailability.id, !territoryAvailability.isOnSale);
    }
  }

  return {
    surface: appleCountriesSurface.name,
    store: appleCountriesSurface.store,
    changes,
    manualBlockers: [],
    applyChanges,
  };
}

/** An app that has never been on sale has no availability yet, so the first one is created whole. */
async function planFirstAppAvailability(
  client: AppleReleaseClient,
  appId: string,
  plannedTerritories: Set<string>,
): Promise<SurfacePlan> {
  const territories = await listTerritories(client);
  requireKnownTerritories(plannedTerritories, territories);
  const changes: StoreChange[] = [...plannedTerritories]
    .sort()
    .map(function createSaleChange(territory) {
      return { field: territory, live: null, planned: ON_SALE };
    });

  async function applyChanges(): Promise<void> {
    await createAppAvailability(client, appId, territories, plannedTerritories);
  }

  return {
    surface: appleCountriesSurface.name,
    store: appleCountriesSurface.store,
    changes,
    manualBlockers: [],
    applyChanges,
  };
}

function pickSaleLabel(isOnSale: boolean): string {
  if (isOnSale) {
    return ON_SALE;
  }

  return OFF_SALE;
}

function requireKnownTerritories(
  plannedTerritories: Set<string>,
  appleTerritories: readonly string[],
): void {
  const knownTerritories = new Set(appleTerritories);

  for (const territory of plannedTerritories) {
    const isKnownTerritory = knownTerritories.has(territory);

    if (!isKnownTerritory) {
      throw new Error(
        `${APPLE_COUNTRIES_LABEL}: Apple has no territory ${territory}. Use a three-letter code such as USA.`,
      );
    }
  }
}

/**
 * The id of the app's availability, or null when the app has never had one.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-appavailabilityv2
 */
async function findAppAvailabilityId(
  client: AppleReleaseClient,
  appId: string,
): Promise<string | null> {
  try {
    const availabilityDocument = await client.request('GET', `/apps/${appId}/appAvailabilityV2`);
    const appAvailability = pickSingleResource(availabilityDocument);
    const hasNoAppAvailability = appAvailability == null;

    if (hasNoAppAvailability) {
      return null;
    }

    return appAvailability.id;
  } catch (error) {
    const hasNoAppAvailability = isMissingResource(error);

    if (hasNoAppAvailability) {
      return null;
    }

    throw error;
  }
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v2-appavailabilities-_id_-territoryavailabilities */
async function listTerritoryAvailabilities(
  client: AppleReleaseClient,
  appAvailabilityId: string,
): Promise<TerritoryAvailability[]> {
  const territoryAvailabilities: TerritoryAvailability[] = [];
  // Relationship ids appear only for relationships named in the include parameter.
  let pageUrl: string | null =
    `${APPLE_API_V2}/appAvailabilities/${appAvailabilityId}/territoryAvailabilities?include=territory&fields[territoryAvailabilities]=available,territory&fields[territories]=currency&limit=${LIST_PAGE_SIZE}`;

  while (pageUrl != null) {
    // biome-ignore lint/performance/noAwaitInLoops: each page needs the next link from the one before.
    const availabilitiesDocument = await client.request('GET', pageUrl);

    for (const availabilityFields of listDocumentResources(availabilitiesDocument)) {
      const id = pickString(availabilityFields, 'id');
      const territory = pickRelationshipId(availabilityFields, 'territory');
      const hasTerritoryAvailability = id != null && territory != null;

      if (hasTerritoryAvailability) {
        const attributes = pickFields(availabilityFields['attributes']);
        const isOnSale = attributes?.['available'] == true;

        territoryAvailabilities.push({ id, territory, isOnSale });
      }
    }

    pageUrl = pickNextPageUrl(availabilitiesDocument);
  }

  return territoryAvailabilities;
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-territories */
async function listTerritories(client: AppleReleaseClient): Promise<string[]> {
  const territories: string[] = [];
  let pageUrl: string | null = `/territories?fields[territories]=currency&limit=${LIST_PAGE_SIZE}`;

  while (pageUrl != null) {
    // biome-ignore lint/performance/noAwaitInLoops: each page needs the next link from the one before.
    const territoriesDocument = await client.request('GET', pageUrl);

    for (const territory of pickResources(territoriesDocument)) {
      territories.push(territory.id);
    }

    pageUrl = pickNextPageUrl(territoriesDocument);
  }

  return territories;
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-territoryavailabilities-_id_ */
async function setTerritoryOnSale(
  client: AppleReleaseClient,
  territoryAvailabilityId: string,
  isOnSale: boolean,
): Promise<void> {
  await client.request('PATCH', `/territoryAvailabilities/${territoryAvailabilityId}`, {
    data: {
      type: 'territoryAvailabilities',
      id: territoryAvailabilityId,
      attributes: { available: isOnSale },
    },
  });
}

/**
 * Creates the app's availability with every Apple territory, on sale only in the planned ones.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v2-appavailabilities
 */
async function createAppAvailability(
  client: AppleReleaseClient,
  appId: string,
  territories: readonly string[],
  plannedTerritories: Set<string>,
): Promise<void> {
  const linkedAvailabilities = territories.map(function linkTerritoryAvailability(territory) {
    return { type: 'territoryAvailabilities', id: createLocalAvailabilityId(territory) };
  });
  const newAvailabilities = territories.map(function createTerritoryAvailability(territory) {
    return {
      type: 'territoryAvailabilities',
      id: createLocalAvailabilityId(territory),
      attributes: { available: plannedTerritories.has(territory) },
      relationships: { territory: { data: { type: 'territories', id: territory } } },
    };
  });

  await client.request('POST', `${APPLE_API_V2}/appAvailabilities`, {
    data: {
      type: 'appAvailabilities',
      attributes: { availableInNewTerritories: false },
      relationships: {
        app: { data: { type: 'apps', id: appId } },
        territoryAvailabilities: { data: linkedAvailabilities },
      },
    },
    included: newAvailabilities,
  });
}

/** The local id that links one new territory availability to the app availability in one request. */
function createLocalAvailabilityId(territory: string): string {
  return `\${${territory}}`;
}
