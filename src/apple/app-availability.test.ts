import assert from 'node:assert/strict';
import test from 'node:test';

import { appleCountriesSurface, parseAppleCountries } from '#src/apple/app-availability';
import type { AppleDocument, AppleReleaseClient } from '#src/apple/client';
import type { LaunchSettings } from '#src/settings/launch-settings';
import { createFakeStoreAccess } from '#src/store-sync/store-access.fake';

const APPLE_API_V2 = 'https://api.appstoreconnect.apple.com/v2';
const SECOND_AVAILABILITIES_PAGE = `${APPLE_API_V2}/appAvailabilities/availability-1/territoryAvailabilities?cursor=page-2`;

interface SentRequest {
  method: string;
  path: string;
  document: unknown;
}

interface FakeAppleStore {
  client: AppleReleaseClient;
  sentRequests: SentRequest[];
}

const firstAvailabilitiesPage: AppleDocument = {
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

const secondAvailabilitiesPage: AppleDocument = {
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

const territoriesDocument: AppleDocument = {
  data: [
    { type: 'territories', id: 'USA', attributes: { currency: 'USD' } },
    { type: 'territories', id: 'GBR', attributes: { currency: 'GBP' } },
  ],
  links: { self: '/territories' },
};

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

function createFakeAppleStore(hasAppAvailability: boolean): FakeAppleStore {
  const sentRequests: SentRequest[] = [];
  const client: AppleReleaseClient = {
    async findApp() {
      return { id: 'app-1', attributes: {} };
    },
    async request(method: string, path: string, document?: unknown): Promise<AppleDocument> {
      const isRead = method == 'GET';

      if (!isRead) {
        sentRequests.push({ method, path, document });

        return { data: { type: 'appAvailabilities', id: 'availability-1', attributes: {} } };
      }

      const isAvailabilityRead = path == '/apps/app-1/appAvailabilityV2';

      if (isAvailabilityRead) {
        if (!hasAppAvailability) {
          throw new Error('App Store Connect request failed (404).');
        }

        return { data: { type: 'appAvailabilities', id: 'availability-1', attributes: {} } };
      }

      const isFirstAvailabilitiesPage = path.startsWith(
        `${APPLE_API_V2}/appAvailabilities/availability-1/territoryAvailabilities?include=territory&`,
      );

      if (isFirstAvailabilitiesPage) {
        return firstAvailabilitiesPage;
      }

      const isSecondAvailabilitiesPage = path == SECOND_AVAILABILITIES_PAGE;

      if (isSecondAvailabilitiesPage) {
        return secondAvailabilitiesPage;
      }

      const isTerritoryList = path.startsWith('/territories?');

      if (isTerritoryList) {
        return territoriesDocument;
      }

      throw new Error(`Unexpected read: ${path}`);
    },
    async findBuild() {
      return null;
    },
    async getPhasedRelease() {
      return null;
    },
    async createPhasedRelease() {
      throw new Error('the countries must not create a phased release.');
    },
    async updatePhasedRelease() {
      throw new Error('the countries must not change a phased release.');
    },
    async getStoreStatus(appId, version) {
      return {
        appId,
        version,
        appStoreState: null,
        releaseType: null,
        buildNumber: null,
        buildProcessingState: null,
        reviewState: null,
        phasedReleaseState: null,
      };
    },
    async ensureVersion() {
      throw new Error('the countries must not create a version.');
    },
    async submitForReview() {
      throw new Error('the countries must not submit for review.');
    },
    async findOrCreateBundleId() {
      throw new Error('the countries must not touch bundle ids.');
    },
    async createCertificate() {
      throw new Error('the countries must not create certificates.');
    },
    async createProfile() {
      throw new Error('the countries must not create profiles.');
    },
    async findEditableVersion() {
      return null;
    },
  };

  return { client, sentRequests };
}

test('parseAppleCountries reads a list of territory codes', function parseCountries(): void {
  assert.deepEqual(parseAppleCountries(['USA', 'GBR']), ['USA', 'GBR']);
  assert.equal(parseAppleCountries(undefined), null);
  assert.throws(
    function parseBadCountries() {
      return parseAppleCountries(['USA', '']);
    },
    { message: 'ios.countries[1] must be non-empty text.' },
  );
});

test('apple countries plan lists each territory whose sale changes across pages', async function planCountryChanges(): Promise<void> {
  const appleStore = createFakeAppleStore(true);
  const surfacePlan = await appleCountriesSurface.planChanges(
    createCountriesSettings(['USA', 'GBR']),
    createFakeStoreAccess({ appleClient: appleStore.client }),
  );

  assert.deepEqual(surfacePlan?.changes, [
    { field: 'GBR', live: 'off sale', planned: 'on sale' },
    { field: 'JPN', live: 'on sale', planned: 'off sale' },
  ]);
  assert.deepEqual(appleStore.sentRequests, []);

  await surfacePlan?.applyChanges();

  assert.deepEqual(appleStore.sentRequests, [
    {
      method: 'PATCH',
      path: '/territoryAvailabilities/gbr-availability',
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
      path: '/territoryAvailabilities/jpn-availability',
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

test('apple countries plan has no changes when the sale matches', async function planNoCountryChanges(): Promise<void> {
  const appleStore = createFakeAppleStore(true);
  const surfacePlan = await appleCountriesSurface.planChanges(
    createCountriesSettings(['USA', 'JPN']),
    createFakeStoreAccess({ appleClient: appleStore.client }),
  );

  assert.deepEqual(surfacePlan?.changes, []);
});

test('apple countries creates the first availability with every territory', async function createFirstAvailability(): Promise<void> {
  const appleStore = createFakeAppleStore(false);
  const surfacePlan = await appleCountriesSurface.planChanges(
    createCountriesSettings(['USA']),
    createFakeStoreAccess({ appleClient: appleStore.client }),
  );

  assert.deepEqual(surfacePlan?.changes, [{ field: 'USA', live: null, planned: 'on sale' }]);

  await surfacePlan?.applyChanges();

  assert.deepEqual(appleStore.sentRequests, [
    {
      method: 'POST',
      path: `${APPLE_API_V2}/appAvailabilities`,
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

test('apple countries rejects a territory Apple does not know', async function rejectUnknownTerritory(): Promise<void> {
  const appleStore = createFakeAppleStore(true);

  await assert.rejects(
    appleCountriesSurface.planChanges(
      createCountriesSettings(['US']),
      createFakeStoreAccess({ appleClient: appleStore.client }),
    ),
    { message: 'ios.countries: Apple has no territory US. Use a three-letter code such as USA.' },
  );
});
