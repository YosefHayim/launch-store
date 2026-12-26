import assert from 'node:assert/strict';
import test from 'node:test';

import type { AppleDocument } from '#src/apple/documents';
import type { AppleReleaseClient } from '#src/apple/client';
import { appleInAppPurchasesSurface } from '#src/apple/in-app-purchases/surface';
import {
  parseAppleInAppPurchases,
  type AppleInAppPurchase,
} from '#src/apple/in-app-purchases/settings';
import type { LaunchSettings } from '#src/settings/launch-settings';
import { createFakeStoreAccess } from '#src/store-sync/store-access.fake';

const APPLE_API_V2 = 'https://api.appstoreconnect.apple.com/v2';

interface SentRequest {
  method: string;
  path: string;
  document: unknown;
}

interface FakeAppleStore {
  client: AppleReleaseClient;
  sentRequests: SentRequest[];
}

/** What the fake store holds: the live products and whether the live one has a price. */
interface LiveCatalog {
  liveProducts: unknown[];
  hasPriceSchedule: boolean;
}

const coinsProduct: AppleInAppPurchase = {
  type: 'CONSUMABLE',
  referenceName: '100 coins',
  localizations: { 'en-US': { name: '100 coins', description: 'A bag of coins.' } },
  price: { territory: 'USA', amount: '0.99' },
};

const liveCoinsProduct = {
  type: 'inAppPurchases',
  id: 'iap-1',
  attributes: { name: '100 coins', productId: 'coins_100', inAppPurchaseType: 'CONSUMABLE' },
};

const liveLocalizationsDocument: AppleDocument = {
  data: [
    {
      type: 'inAppPurchaseLocalizations',
      id: 'loc-en',
      attributes: { locale: 'en-US', name: '100 coins', description: 'Old text.' },
    },
  ],
};

const manualPricesDocument: AppleDocument = {
  data: [
    {
      type: 'inAppPurchasePrices',
      id: 'price-old',
      attributes: { startDate: null, endDate: '2020-01-01' },
      relationships: {
        inAppPurchasePricePoint: { data: { type: 'inAppPurchasePricePoints', id: 'point-old' } },
      },
    },
    {
      type: 'inAppPurchasePrices',
      id: 'price-now',
      attributes: { startDate: '2020-01-01', endDate: null },
      relationships: {
        inAppPurchasePricePoint: { data: { type: 'inAppPurchasePricePoints', id: 'point-099' } },
      },
    },
  ],
  included: [
    { type: 'inAppPurchasePricePoints', id: 'point-old', attributes: { customerPrice: '0.49' } },
    { type: 'inAppPurchasePricePoints', id: 'point-099', attributes: { customerPrice: '0.99' } },
  ],
};

const pricePointsDocument: AppleDocument = {
  data: [
    { type: 'inAppPurchasePricePoints', id: 'point-099', attributes: { customerPrice: '0.99' } },
    { type: 'inAppPurchasePricePoints', id: 'point-199', attributes: { customerPrice: '1.99' } },
  ],
};

function createProductSettings(inAppPurchase: AppleInAppPurchase): LaunchSettings {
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
      inAppPurchases: { coins_100: inAppPurchase },
    },
  };
}

function createFakeAppleStore(liveCatalog: LiveCatalog): FakeAppleStore {
  const sentRequests: SentRequest[] = [];
  const client: AppleReleaseClient = {
    async findApp() {
      return { id: 'app-1', attributes: {} };
    },
    async request(method: string, path: string, document?: unknown): Promise<AppleDocument> {
      const isRead = method == 'GET';

      if (!isRead) {
        sentRequests.push({ method, path, document });

        return { data: { type: 'inAppPurchases', id: 'iap-new', attributes: {} } };
      }

      const isProductList = path.startsWith(
        '/apps/app-1/inAppPurchasesV2?filter[productId]=coins_100&',
      );

      if (isProductList) {
        return { data: liveCatalog.liveProducts };
      }

      const isLocalizationList = path.startsWith(
        `${APPLE_API_V2}/inAppPurchases/iap-1/inAppPurchaseLocalizations`,
      );

      if (isLocalizationList) {
        return liveLocalizationsDocument;
      }

      const isScheduleRead = path == `${APPLE_API_V2}/inAppPurchases/iap-1/iapPriceSchedule`;

      if (isScheduleRead) {
        if (!liveCatalog.hasPriceSchedule) {
          throw new Error('App Store Connect request failed (404).');
        }

        return { data: { type: 'inAppPurchasePriceSchedules', id: 'iap-1', attributes: {} } };
      }

      const isManualPriceList = path.startsWith(
        '/inAppPurchasePriceSchedules/iap-1/manualPrices?filter[territory]=USA&',
      );

      if (isManualPriceList) {
        return manualPricesDocument;
      }

      const isPricePointList = path.includes('/pricePoints?filter[territory]=USA&');

      if (isPricePointList) {
        return pricePointsDocument;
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
      throw new Error('in-app purchases must not create a phased release.');
    },
    async updatePhasedRelease() {
      throw new Error('in-app purchases must not change a phased release.');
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
      throw new Error('in-app purchases must not create a version.');
    },
    async submitForReview() {
      throw new Error('in-app purchases must not submit for review.');
    },
    async findOrCreateBundleId() {
      throw new Error('in-app purchases must not touch bundle ids.');
    },
    async createCertificate() {
      throw new Error('in-app purchases must not create certificates.');
    },
    async createProfile() {
      throw new Error('in-app purchases must not create profiles.');
    },
    async findEditableVersion() {
      return null;
    },
  };

  return { client, sentRequests };
}

test('in-app purchases plan lists only what differs from App Store Connect', async function planInAppPurchases(): Promise<void> {
  const appleStore = createFakeAppleStore({
    liveProducts: [liveCoinsProduct],
    hasPriceSchedule: true,
  });
  const surfacePlan = await appleInAppPurchasesSurface.planChanges(
    createProductSettings(coinsProduct),
    createFakeStoreAccess({ appleClient: appleStore.client }),
  );

  assert.ok(surfacePlan != null);
  assert.deepEqual(surfacePlan.changes, [
    { field: 'coins_100.en-US.description', live: 'Old text.', planned: 'A bag of coins.' },
  ]);

  await surfacePlan.applyChanges();

  assert.deepEqual(appleStore.sentRequests, [
    {
      method: 'PATCH',
      path: '/inAppPurchaseLocalizations/loc-en',
      document: {
        data: {
          type: 'inAppPurchaseLocalizations',
          id: 'loc-en',
          attributes: { name: '100 coins', description: 'A bag of coins.' },
        },
      },
    },
  ]);
});

test('in-app purchases apply sets a changed price from the matching Apple tier', async function applyPriceChange(): Promise<void> {
  const appleStore = createFakeAppleStore({
    liveProducts: [liveCoinsProduct],
    hasPriceSchedule: true,
  });
  const pricierCoins = {
    ...coinsProduct,
    localizations: { 'en-US': { name: '100 coins', description: 'Old text.' } },
    price: { territory: 'USA', amount: '1.99' },
  };
  const surfacePlan = await appleInAppPurchasesSurface.planChanges(
    createProductSettings(pricierCoins),
    createFakeStoreAccess({ appleClient: appleStore.client }),
  );

  assert.ok(surfacePlan != null);
  assert.deepEqual(surfacePlan.changes, [
    { field: 'coins_100.price', live: '0.99 USA', planned: '1.99 USA' },
  ]);

  await surfacePlan.applyChanges();

  assert.equal(appleStore.sentRequests.length, 1);
  assert.equal(appleStore.sentRequests[0]?.path, '/inAppPurchasePriceSchedules');
  assert.deepEqual(appleStore.sentRequests[0]?.document, {
    data: {
      type: 'inAppPurchasePriceSchedules',
      relationships: {
        inAppPurchase: { data: { type: 'inAppPurchases', id: 'iap-1' } },
        baseTerritory: { data: { type: 'territories', id: 'USA' } },
        manualPrices: { data: [{ type: 'inAppPurchasePrices', id: '${basePrice}' }] },
      },
    },
    included: [
      {
        type: 'inAppPurchasePrices',
        id: '${basePrice}',
        attributes: { startDate: null },
        relationships: {
          inAppPurchaseV2: { data: { type: 'inAppPurchases', id: 'iap-1' } },
          inAppPurchasePricePoint: { data: { type: 'inAppPurchasePricePoints', id: 'point-199' } },
        },
      },
    ],
  });
});

test('in-app purchases apply creates a missing product with its localization and price', async function applyNewProduct(): Promise<void> {
  const appleStore = createFakeAppleStore({ liveProducts: [], hasPriceSchedule: false });
  const surfacePlan = await appleInAppPurchasesSurface.planChanges(
    createProductSettings(coinsProduct),
    createFakeStoreAccess({ appleClient: appleStore.client }),
  );

  assert.ok(surfacePlan != null);
  assert.deepEqual(surfacePlan.changes, [
    { field: 'coins_100.type', live: null, planned: 'CONSUMABLE' },
    { field: 'coins_100.referenceName', live: null, planned: '100 coins' },
    { field: 'coins_100.en-US.name', live: null, planned: '100 coins' },
    { field: 'coins_100.en-US.description', live: null, planned: 'A bag of coins.' },
    { field: 'coins_100.price', live: null, planned: '0.99 USA' },
  ]);

  await surfacePlan.applyChanges();

  const sentPaths = appleStore.sentRequests.map(function pickSentPath(sentRequest) {
    return `${sentRequest.method} ${sentRequest.path}`;
  });

  assert.deepEqual(sentPaths, [
    `POST ${APPLE_API_V2}/inAppPurchases`,
    'POST /inAppPurchaseLocalizations',
    'POST /inAppPurchasePriceSchedules',
  ]);
  assert.deepEqual(appleStore.sentRequests[0]?.document, {
    data: {
      type: 'inAppPurchases',
      attributes: { name: '100 coins', productId: 'coins_100', inAppPurchaseType: 'CONSUMABLE' },
      relationships: { app: { data: { type: 'apps', id: 'app-1' } } },
    },
  });
});

test('in-app purchases plan rejects a type Apple cannot change', async function rejectTypeChange(): Promise<void> {
  const appleStore = createFakeAppleStore({
    liveProducts: [liveCoinsProduct],
    hasPriceSchedule: true,
  });

  await assert.rejects(
    appleInAppPurchasesSurface.planChanges(
      createProductSettings({ ...coinsProduct, type: 'NON_CONSUMABLE' }),
      createFakeStoreAccess({ appleClient: appleStore.client }),
    ),
    {
      message:
        'ios.inAppPurchases.coins_100.type is NON_CONSUMABLE, but App Store Connect has CONSUMABLE. Apple cannot change the type of a product; use a new product ID.',
    },
  );
});

test('in-app purchases apply stops before any write when Apple has no such price tier', async function rejectUnknownTier(): Promise<void> {
  const appleStore = createFakeAppleStore({
    liveProducts: [liveCoinsProduct],
    hasPriceSchedule: true,
  });
  const surfacePlan = await appleInAppPurchasesSurface.planChanges(
    createProductSettings({ ...coinsProduct, price: { territory: 'USA', amount: '1.23' } }),
    createFakeStoreAccess({ appleClient: appleStore.client }),
  );

  assert.ok(surfacePlan != null);
  await assert.rejects(surfacePlan.applyChanges(), {
    message:
      'ios.inAppPurchases.coins_100.price: Apple has no 1.23 price in USA. Pick an Apple price tier.',
  });
  assert.deepEqual(appleStore.sentRequests, []);
});

test('parseAppleInAppPurchases rejects an unknown product type', function rejectProductType(): void {
  assert.throws(
    function parseBadType() {
      return parseAppleInAppPurchases({ coins_100: { ...coinsProduct, type: 'SUBSCRIPTION' } });
    },
    {
      message:
        'ios.inAppPurchases.coins_100.type must be one of: CONSUMABLE, NON_CONSUMABLE, NON_RENEWING_SUBSCRIPTION.',
    },
  );
});
