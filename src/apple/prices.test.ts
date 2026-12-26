import assert from 'node:assert/strict';
import test from 'node:test';

import type { AppleDocument } from '#src/apple/documents';
import type { AppleReleaseClient } from '#src/apple/client';
import {
  appleAppPriceSurface,
  findAppPricePointId,
  listEqualizedAppPrices,
  parseAppleAppPrice,
} from '#src/apple/prices';
import type { LaunchSettings } from '#src/settings/launch-settings';
import { createFakeStoreAccess } from '#src/store-sync/store-access.fake';

const APPLE_API_V3 = 'https://api.appstoreconnect.apple.com/v3';
const SECOND_PRICE_POINTS_PAGE = '/apps/app-1/appPricePoints?cursor=page-2';

interface SentRequest {
  method: string;
  path: string;
  document: unknown;
}

interface FakeAppleStore {
  client: AppleReleaseClient;
  sentRequests: SentRequest[];
}

const manualPricesDocument: AppleDocument = {
  data: [
    {
      type: 'appPrices',
      id: 'price-old',
      attributes: { startDate: null, endDate: '2020-01-01' },
      relationships: { appPricePoint: { data: { type: 'appPricePoints', id: 'point-old' } } },
    },
    {
      type: 'appPrices',
      id: 'price-now',
      attributes: { startDate: '2020-01-01', endDate: null },
      relationships: { appPricePoint: { data: { type: 'appPricePoints', id: 'point-099' } } },
    },
  ],
  included: [
    { type: 'appPricePoints', id: 'point-old', attributes: { customerPrice: '0.49' } },
    { type: 'appPricePoints', id: 'point-099', attributes: { customerPrice: '0.99' } },
  ],
};

const firstPricePointsPage: AppleDocument = {
  data: [{ type: 'appPricePoints', id: 'point-099', attributes: { customerPrice: '0.99' } }],
  links: { self: '/apps/app-1/appPricePoints', next: SECOND_PRICE_POINTS_PAGE },
};

const secondPricePointsPage: AppleDocument = {
  data: [{ type: 'appPricePoints', id: 'point-199', attributes: { customerPrice: '1.99' } }],
  links: { self: SECOND_PRICE_POINTS_PAGE },
};

const equalizationsDocument: AppleDocument = {
  data: [
    {
      type: 'appPricePoints',
      id: 'point-gbr',
      attributes: { customerPrice: '1.99' },
      relationships: { territory: { data: { type: 'territories', id: 'GBR' } } },
    },
    {
      type: 'appPricePoints',
      id: 'point-jpn',
      attributes: { customerPrice: '300' },
      relationships: { territory: { data: { type: 'territories', id: 'JPN' } } },
    },
  ],
  included: [{ type: 'territories', id: 'GBR', attributes: { currency: 'GBP' } }],
};

function createPriceSettings(amount: string): LaunchSettings {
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
      price: { territory: 'USA', amount },
    },
  };
}

function createFakeAppleStore(hasPriceSchedule: boolean): FakeAppleStore {
  const sentRequests: SentRequest[] = [];
  const client: AppleReleaseClient = {
    async findApp() {
      return { id: 'app-1', attributes: {} };
    },
    async request(method: string, path: string, document?: unknown): Promise<AppleDocument> {
      const isRead = method == 'GET';

      if (!isRead) {
        sentRequests.push({ method, path, document });

        return { data: { type: 'appPriceSchedules', id: 'app-1', attributes: {} } };
      }

      const isScheduleRead = path == '/apps/app-1/appPriceSchedule';

      if (isScheduleRead) {
        if (!hasPriceSchedule) {
          throw new Error('App Store Connect request failed (404).');
        }

        return { data: { type: 'appPriceSchedules', id: 'app-1', attributes: {} } };
      }

      const isManualPriceList = path.startsWith(
        '/appPriceSchedules/app-1/manualPrices?filter[territory]=USA&',
      );

      if (isManualPriceList) {
        return manualPricesDocument;
      }

      const isFirstPricePointsPage = path.startsWith(
        '/apps/app-1/appPricePoints?filter[territory]=USA&',
      );

      if (isFirstPricePointsPage) {
        return firstPricePointsPage;
      }

      const isSecondPricePointsPage = path == SECOND_PRICE_POINTS_PAGE;

      if (isSecondPricePointsPage) {
        return secondPricePointsPage;
      }

      const isEqualizationList = path.startsWith(
        `${APPLE_API_V3}/appPricePoints/point-199/equalizations?`,
      );

      if (isEqualizationList) {
        return equalizationsDocument;
      }

      throw new Error(`Unexpected GET ${path}`);
    },
    async findBuild() {
      return null;
    },
    async getPhasedRelease() {
      return null;
    },
    async createPhasedRelease() {
      throw new Error('the app price must not create a phased release.');
    },
    async updatePhasedRelease() {
      throw new Error('the app price must not change a phased release.');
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
      throw new Error('the app price must not create a version.');
    },
    async submitForReview() {
      throw new Error('the app price must not submit for review.');
    },
    async findOrCreateBundleId() {
      throw new Error('the app price must not touch bundle ids.');
    },
    async createCertificate() {
      throw new Error('the app price must not create certificates.');
    },
    async createProfile() {
      throw new Error('the app price must not create profiles.');
    },
    async findEditableVersion() {
      return null;
    },
  };

  return { client, sentRequests };
}

test('parseAppleAppPrice rejects an amount that is not a number', function rejectBadAmount(): void {
  assert.equal(parseAppleAppPrice(undefined), null);
  assert.throws(
    function parseWordAmount() {
      parseAppleAppPrice({ territory: 'USA', amount: 'free' });
    },
    { message: 'ios.price.amount must be a number such as 0.99, not free.' },
  );
});

test('app price plan has no change when the live price matches', async function planSamePrice(): Promise<void> {
  const appleStore = createFakeAppleStore(true);
  const surfacePlan = await appleAppPriceSurface.planChanges(
    createPriceSettings('0.99'),
    createFakeStoreAccess({ appleClient: appleStore.client }),
  );

  assert.ok(surfacePlan != null);
  assert.deepEqual(surfacePlan.changes, []);

  await surfacePlan.applyChanges();

  assert.deepEqual(appleStore.sentRequests, []);
});

test('app price apply sets the tier from a later page when the app has no price yet', async function applyFirstPrice(): Promise<void> {
  const appleStore = createFakeAppleStore(false);
  const surfacePlan = await appleAppPriceSurface.planChanges(
    createPriceSettings('1.99'),
    createFakeStoreAccess({ appleClient: appleStore.client }),
  );

  assert.ok(surfacePlan != null);
  assert.deepEqual(surfacePlan.changes, [{ field: 'price', live: null, planned: '1.99 USA' }]);

  await surfacePlan.applyChanges();

  assert.deepEqual(appleStore.sentRequests, [
    {
      method: 'POST',
      path: '/appPriceSchedules',
      document: {
        data: {
          type: 'appPriceSchedules',
          relationships: {
            app: { data: { type: 'apps', id: 'app-1' } },
            baseTerritory: { data: { type: 'territories', id: 'USA' } },
            manualPrices: { data: [{ type: 'appPrices', id: '${appPrice}' }] },
          },
        },
        included: [
          {
            type: 'appPrices',
            id: '${appPrice}',
            attributes: { startDate: null },
            relationships: {
              appPricePoint: { data: { type: 'appPricePoints', id: 'point-199' } },
            },
          },
        ],
      },
    },
  ]);
});

test('app price plan stops when Apple has no tier for the amount', async function rejectMissingTier(): Promise<void> {
  const appleStore = createFakeAppleStore(true);

  await assert.rejects(
    findAppPricePointId(appleStore.client, 'app-1', { territory: 'USA', amount: '1.49' }),
    { message: 'ios.price: Apple has no 1.49 price in USA. Pick an Apple price tier.' },
  );
});

test('listEqualizedAppPrices lists the price in each other territory', async function listOtherTerritories(): Promise<void> {
  const appleStore = createFakeAppleStore(true);
  const equalizedPrices = await listEqualizedAppPrices(appleStore.client, 'point-199');

  assert.deepEqual(equalizedPrices, [
    { territory: 'GBR', currency: 'GBP', customerPrice: '1.99' },
    { territory: 'JPN', currency: null, customerPrice: '300' },
  ]);
});
