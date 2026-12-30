import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock, type Mock } from 'node:test';

import { appleCountriesSurface, parseAppleCountries } from '#src/apple/app-availability';
import { createAppleReply, createTestAppleCredentials } from '#src/apple/connection/apple-api.fake';
import { AppleClient } from '#src/apple/connection/client';
import type { LaunchSettings } from '#src/settings/launch-settings';
import type { StoreAccess } from '#src/store-sync/store-surface';
import { createFakeStoreAccess } from '#src/store-sync/store-access.fake';

const APPLE_API = 'https://api.appstoreconnect.apple.com/v1';
const APPLE_API_V2 = 'https://api.appstoreconnect.apple.com/v2';
const SECOND_AVAILABILITIES_PAGE = `${APPLE_API_V2}/appAvailabilities/availability-1/territoryAvailabilities?cursor=page-2`;

const appleCredentials = createTestAppleCredentials();

const appDocument = {
  data: [{ type: 'apps', id: 'app-1', attributes: { bundleId: 'com.demo.app' } }],
};

const appAvailabilityDocument = {
  data: { type: 'appAvailabilities', id: 'availability-1', attributes: {} },
};

const missingResourceDocument = {
  errors: [{ status: '404', code: 'NOT_FOUND', detail: 'The app has no availability.' }],
};

const firstAvailabilitiesPage = {
  data: [
    {
      type: 'territoryAvailabilities',
      id: 'usa-availability',
      attributes: { available: true },
      relationships: { territory: { data: { type: 'territories', id: 'USA' } } },
    },
    {
      type: 'territoryAvailabilities',
      id: 'gbr-availability',
      attributes: { available: false },
      relationships: { territory: { data: { type: 'territories', id: 'GBR' } } },
    },
  ],
  links: { self: 'page-1', next: SECOND_AVAILABILITIES_PAGE },
};

const secondAvailabilitiesPage = {
  data: [
    {
      type: 'territoryAvailabilities',
      id: 'jpn-availability',
      attributes: { available: true },
      relationships: { territory: { data: { type: 'territories', id: 'JPN' } } },
    },
  ],
  links: { self: SECOND_AVAILABILITIES_PAGE },
};

const territoriesDocument = {
  data: [
    { type: 'territories', id: 'USA', attributes: { currency: 'USD' } },
    { type: 'territories', id: 'GBR', attributes: { currency: 'GBP' } },
  ],
  links: { self: `${APPLE_API}/territories` },
};

/** One request the code sent to App Store Connect that changes the store. */
interface StoreWrite {
  method: string;
  url: string;
  document: unknown;
}

function createCountriesSettings(countries: string[]): LaunchSettings {
  return {
    name: 'Demo',
    projectPath: '.',
    ios: {
      name: 'Demo',
      bundleId: 'com.demo.app',
      version: '1.0.0',
      buildNumber: 1,
      scheme: 'Demo',
      projectPath: '.',
      countries,
    },
  };
}

/** Answers like App Store Connect for an app that already has an availability. */
async function replyWithAppAvailability(
  requestTarget: Parameters<typeof fetch>[0],
  requestInit?: RequestInit,
): Promise<Response> {
  const url = String(requestTarget);
  const isStoreWrite = requestInit?.method != 'GET';

  if (isStoreWrite) {
    return createAppleReply(appAvailabilityDocument);
  }

  const isAppLookup = url.startsWith(`${APPLE_API}/apps?filter[bundleId]=com.demo.app`);

  if (isAppLookup) {
    return createAppleReply(appDocument);
  }

  const isAvailabilityLookup = url == `${APPLE_API}/apps/app-1/appAvailabilityV2`;

  if (isAvailabilityLookup) {
    return createAppleReply(appAvailabilityDocument);
  }

  const isFirstAvailabilitiesPage = url.startsWith(
    `${APPLE_API_V2}/appAvailabilities/availability-1/territoryAvailabilities?include=territory&`,
  );

  if (isFirstAvailabilitiesPage) {
    return createAppleReply(firstAvailabilitiesPage);
  }

  const isSecondAvailabilitiesPage = url == SECOND_AVAILABILITIES_PAGE;

  if (isSecondAvailabilitiesPage) {
    return createAppleReply(secondAvailabilitiesPage);
  }

  const isTerritoryList = url.startsWith(`${APPLE_API}/territories?`);

  if (isTerritoryList) {
    return createAppleReply(territoriesDocument);
  }

  return createAppleReply({ errors: [{ detail: `No canned reply for ${url}` }] }, 400);
}

/** Answers like App Store Connect for an app that has never been on sale. */
async function replyWithoutAppAvailability(
  requestTarget: Parameters<typeof fetch>[0],
  requestInit?: RequestInit,
): Promise<Response> {
  const isAvailabilityLookup = String(requestTarget) == `${APPLE_API}/apps/app-1/appAvailabilityV2`;

  if (isAvailabilityLookup) {
    return createAppleReply(missingResourceDocument, 404);
  }

  return replyWithAppAvailability(requestTarget, requestInit);
}

function listStoreWrites(appleFetch: Mock<typeof fetch>): StoreWrite[] {
  const storeWrites: StoreWrite[] = [];

  for (const call of appleFetch.mock.calls) {
    const [requestTarget, requestInit] = call.arguments;
    const method = requestInit?.method ?? 'GET';
    const isStoreWrite = method != 'GET';

    if (isStoreWrite) {
      storeWrites.push({
        method,
        url: String(requestTarget),
        document: JSON.parse(String(requestInit?.body)),
      });
    }
  }

  return storeWrites;
}

describe('parseAppleCountries', function describeParseAppleCountries() {
  it('reads a list of territory codes', function readTerritoryCodes() {
    assert.deepEqual(parseAppleCountries(['USA', 'GBR']), ['USA', 'GBR']);
  });

  it('returns null when ios.countries is missing', function readMissingCountries() {
    assert.equal(parseAppleCountries(undefined), null);
  });

  it('rejects an empty territory code', function rejectEmptyCode() {
    assert.throws(
      function parseEmptyCode() {
        return parseAppleCountries(['USA', '']);
      },
      { message: 'ios.countries[1] must be non-empty text.' },
    );
  });
});

describe('appleCountriesSurface', function describeAppleCountriesSurface() {
  let appleFetch: Mock<typeof fetch>;
  let storeAccess: StoreAccess;

  beforeEach(function createAppleStore() {
    appleFetch = mock.fn<typeof fetch>(replyWithAppAvailability);
    storeAccess = createFakeStoreAccess({
      appleClient: new AppleClient(appleCredentials, { fetchImpl: appleFetch, maxRetries: 0 }),
    });
  });

  afterEach(function resetAppleStore() {
    mock.reset();
  });

  it('plans each territory whose sale changes across pages', async function planSaleChanges() {
    const surfacePlan = await appleCountriesSurface.planChanges(
      createCountriesSettings(['USA', 'GBR']),
      storeAccess,
    );

    assert.deepEqual(surfacePlan?.changes, [
      { field: 'GBR', live: 'off sale', planned: 'on sale' },
      { field: 'JPN', live: 'on sale', planned: 'off sale' },
    ]);
    assert.deepEqual(listStoreWrites(appleFetch), []);
  });

  it('changes only the territories in the plan', async function applySaleChanges() {
    const surfacePlan = await appleCountriesSurface.planChanges(
      createCountriesSettings(['USA', 'GBR']),
      storeAccess,
    );

    await surfacePlan?.applyChanges();

    assert.deepEqual(listStoreWrites(appleFetch), [
      {
        method: 'PATCH',
        url: `${APPLE_API}/territoryAvailabilities/gbr-availability`,
        document: {
          data: {
            type: 'territoryAvailabilities',
            id: 'gbr-availability',
            attributes: { available: true },
          },
        },
      },
      {
        method: 'PATCH',
        url: `${APPLE_API}/territoryAvailabilities/jpn-availability`,
        document: {
          data: {
            type: 'territoryAvailabilities',
            id: 'jpn-availability',
            attributes: { available: false },
          },
        },
      },
    ]);
  });

  it('has no changes when the sale matches', async function planMatchingSale() {
    const surfacePlan = await appleCountriesSurface.planChanges(
      createCountriesSettings(['USA', 'JPN']),
      storeAccess,
    );

    assert.deepEqual(surfacePlan?.changes, []);
  });

  it('creates the first availability with every territory', async function createFirstAvailability() {
    appleFetch.mock.mockImplementation(replyWithoutAppAvailability);

    const surfacePlan = await appleCountriesSurface.planChanges(
      createCountriesSettings(['USA']),
      storeAccess,
    );

    assert.deepEqual(surfacePlan?.changes, [{ field: 'USA', live: null, planned: 'on sale' }]);

    await surfacePlan?.applyChanges();

    assert.deepEqual(listStoreWrites(appleFetch), [
      {
        method: 'POST',
        url: `${APPLE_API_V2}/appAvailabilities`,
        document: {
          data: {
            type: 'appAvailabilities',
            attributes: { availableInNewTerritories: false },
            relationships: {
              app: { data: { type: 'apps', id: 'app-1' } },
              territoryAvailabilities: {
                data: [
                  { type: 'territoryAvailabilities', id: '${USA}' },
                  { type: 'territoryAvailabilities', id: '${GBR}' },
                ],
              },
            },
          },
          included: [
            {
              type: 'territoryAvailabilities',
              id: '${USA}',
              attributes: { available: true },
              relationships: { territory: { data: { type: 'territories', id: 'USA' } } },
            },
            {
              type: 'territoryAvailabilities',
              id: '${GBR}',
              attributes: { available: false },
              relationships: { territory: { data: { type: 'territories', id: 'GBR' } } },
            },
          ],
        },
      },
    ]);
  });

  it('rejects a territory Apple does not know', async function rejectUnknownTerritory() {
    await assert.rejects(
      appleCountriesSurface.planChanges(createCountriesSettings(['US']), storeAccess),
      { message: 'ios.countries: Apple has no territory US. Use a three-letter code such as USA.' },
    );
  });

  it('stops on an App Store Connect failure other than a missing availability', async function stopOnStoreFailure() {
    appleFetch.mock.mockImplementation(async function replyForbidden() {
      return createAppleReply({ errors: [{ detail: 'Forbidden resource' }] }, 403);
    });

    await assert.rejects(
      appleCountriesSurface.planChanges(createCountriesSettings(['USA']), storeAccess),
      {
        message:
          'App Store Connect GET /apps?filter[bundleId]=com.demo.app&limit=1&fields[apps]=name,bundleId failed (403): Forbidden resource',
      },
    );
  });
});
