import assert from 'node:assert/strict';
import test from 'node:test';

import type { androidpublisher_v3 } from '@googleapis/androidpublisher';

import {
  parsePlayOneTimeProducts,
  type PlayOneTimeProducts,
} from '#src/google-play/one-time-products/settings';
import { playOneTimeProductsSurface } from '#src/google-play/one-time-products/surface';
import type { PlayOneTimeProductsClient } from '#src/google-play/one-time-products/live-state';
import type { LaunchSettings } from '#src/settings/launch-settings';
import { createFakeStoreAccess } from '#src/store-sync/store-access.fake';

function createProductSettings(oneTimeProducts: PlayOneTimeProducts): LaunchSettings {
  return {
    name: 'Demo',
    projectPath: '.',
    android: {
      name: 'Demo',
      packageName: 'com.demo.app',
      version: '1.0.0',
      versionCode: 1,
      track: 'production',
      projectPath: '.',
      oneTimeProducts,
    },
  };
}

const coinsProduct = {
  listings: { 'en-US': { title: '100 coins', description: 'A bag of coins.' } },
  price: { currency: 'USD', amount: '0.99' },
};

const liveCoinsProduct: androidpublisher_v3.Schema$OneTimeProduct = {
  packageName: 'com.demo.app',
  productId: 'coins_100',
  listings: [
    { languageCode: 'en-US', title: '100 coins', description: 'Old text.' },
    { languageCode: 'fr-FR', title: '100 pièces', description: 'Un sac de pièces.' },
  ],
  regionsVersion: { version: '2025/01' },
  purchaseOptions: [
    {
      purchaseOptionId: 'buy',
      buyOption: { legacyCompatible: true },
      regionalPricingAndAvailabilityConfigs: [
        {
          regionCode: 'DE',
          price: { currencyCode: 'EUR', units: '1', nanos: 90_000_000 },
          availability: 'AVAILABLE',
        },
        {
          regionCode: 'US',
          price: { currencyCode: 'USD', units: '0', nanos: 990_000_000 },
          availability: 'AVAILABLE',
        },
      ],
    },
  ],
};

function createFakePlayStore(liveProducts: androidpublisher_v3.Schema$OneTimeProduct[]): {
  client: PlayOneTimeProductsClient;
  calls: string[];
  savedProducts: androidpublisher_v3.Schema$OneTimeProduct[];
} {
  const calls: string[] = [];
  const savedProducts: androidpublisher_v3.Schema$OneTimeProduct[] = [];
  const client: PlayOneTimeProductsClient = {
    monetization: {
      onetimeproducts: {
        async list({ packageName }) {
          calls.push(`list ${packageName}`);

          return { data: { oneTimeProducts: liveProducts } };
        },
        async patch(productUpsert) {
          calls.push(
            `patch ${productUpsert.productId} ${productUpsert['regionsVersion.version']} ${productUpsert.updateMask}`,
          );
          savedProducts.push(productUpsert.requestBody);
        },
        purchaseOptions: {
          async batchUpdateStates({ productId, requestBody: activationBatch }) {
            const purchaseOptionIds = (activationBatch.requests ?? []).map(
              function pickPurchaseOptionId(optionActivation) {
                return optionActivation.activatePurchaseOptionRequest?.purchaseOptionId;
              },
            );

            calls.push(`activate ${productId} ${purchaseOptionIds.join(',')}`);
          },
        },
      },
      async convertRegionPrices({ requestBody: priceConversion }) {
        calls.push(`convert ${JSON.stringify(priceConversion.price)}`);

        return {
          data: {
            regionVersion: { version: '2025/03' },
            convertedRegionPrices: {
              US: {
                regionCode: 'US',
                price: { currencyCode: 'USD', units: '1', nanos: 990_000_000 },
              },
            },
            convertedOtherRegionsPrice: {
              usdPrice: { currencyCode: 'USD', units: '1', nanos: 990_000_000 },
              eurPrice: { currencyCode: 'EUR', units: '1', nanos: 890_000_000 },
            },
          },
        };
      },
    },
  };

  return { client, calls, savedProducts };
}

test('one-time products plan lists listing changes and ignores prices in other currencies', async function planOneTimeProducts(): Promise<void> {
  const playStore = createFakePlayStore([liveCoinsProduct]);
  const surfacePlan = await playOneTimeProductsSurface.planChanges(
    createProductSettings({ coins_100: coinsProduct }),
    createFakeStoreAccess({ playOneTimeProductsClient: playStore.client }),
  );

  assert.ok(surfacePlan != null);
  assert.deepEqual(surfacePlan.changes, [
    { field: 'coins_100.en-US.description', live: 'Old text.', planned: 'A bag of coins.' },
  ]);
  assert.deepEqual(playStore.calls, ['list com.demo.app']);
});

test('one-time products apply keeps live languages and prices when only a listing changed', async function applyListingChange(): Promise<void> {
  const playStore = createFakePlayStore([liveCoinsProduct]);
  const surfacePlan = await playOneTimeProductsSurface.planChanges(
    createProductSettings({ coins_100: coinsProduct }),
    createFakeStoreAccess({ playOneTimeProductsClient: playStore.client }),
  );

  assert.ok(surfacePlan != null);
  await surfacePlan.applyChanges();

  assert.deepEqual(playStore.calls.slice(1), ['patch coins_100 2025/01 listings,purchaseOptions']);
  assert.deepEqual(playStore.savedProducts[0]?.listings, [
    { languageCode: 'fr-FR', title: '100 pièces', description: 'Un sac de pièces.' },
    { languageCode: 'en-US', title: '100 coins', description: 'A bag of coins.' },
  ]);
  assert.deepEqual(playStore.savedProducts[0]?.purchaseOptions, liveCoinsProduct.purchaseOptions);
});

test('one-time products apply converts a changed price for every region', async function applyPriceChange(): Promise<void> {
  const playStore = createFakePlayStore([liveCoinsProduct]);
  const pricierCoins = {
    listings: { 'en-US': { title: '100 coins', description: 'Old text.' } },
    price: { currency: 'USD', amount: '1.99' },
  };
  const surfacePlan = await playOneTimeProductsSurface.planChanges(
    createProductSettings({ coins_100: pricierCoins }),
    createFakeStoreAccess({ playOneTimeProductsClient: playStore.client }),
  );

  assert.ok(surfacePlan != null);
  assert.deepEqual(surfacePlan.changes, [
    { field: 'coins_100.price', live: '0.99 USD', planned: '1.99 USD' },
  ]);

  await surfacePlan.applyChanges();

  assert.deepEqual(playStore.calls.slice(1), [
    'convert {"currencyCode":"USD","units":"1","nanos":990000000}',
    'patch coins_100 2025/03 listings,purchaseOptions',
  ]);
  assert.deepEqual(
    playStore.savedProducts[0]?.purchaseOptions?.[0]?.regionalPricingAndAvailabilityConfigs,
    [
      {
        regionCode: 'US',
        price: { currencyCode: 'USD', units: '1', nanos: 990_000_000 },
        availability: 'AVAILABLE',
      },
    ],
  );
});

test('one-time products apply creates a missing product and activates its buy option', async function applyNewProduct(): Promise<void> {
  const playStore = createFakePlayStore([]);
  const surfacePlan = await playOneTimeProductsSurface.planChanges(
    createProductSettings({ coins_100: coinsProduct }),
    createFakeStoreAccess({ playOneTimeProductsClient: playStore.client }),
  );

  assert.ok(surfacePlan != null);
  assert.deepEqual(surfacePlan.changes, [
    { field: 'coins_100.en-US.title', live: null, planned: '100 coins' },
    { field: 'coins_100.en-US.description', live: null, planned: 'A bag of coins.' },
    { field: 'coins_100.price', live: null, planned: '0.99 USD' },
  ]);

  await surfacePlan.applyChanges();

  assert.deepEqual(playStore.calls.slice(1), [
    'convert {"currencyCode":"USD","units":"0","nanos":990000000}',
    'patch coins_100 2025/03 listings,purchaseOptions',
    'activate coins_100 buy',
  ]);
  assert.equal(playStore.savedProducts[0]?.purchaseOptions?.[0]?.purchaseOptionId, 'buy');
});

const liveCoinsListings = {
  listings: { 'en-US': { title: '100 coins', description: 'Old text.' } },
  price: { currency: 'USD', amount: '0.99' },
};

test('a product that is saved but still a draft is shown as a change and put on sale', async function activateDraftProduct(): Promise<void> {
  const draftCoinsProduct = {
    ...liveCoinsProduct,
    purchaseOptions: [{ ...liveCoinsProduct.purchaseOptions?.[0], state: 'DRAFT' }],
  };
  const playStore = createFakePlayStore([draftCoinsProduct]);
  const surfacePlan = await playOneTimeProductsSurface.planChanges(
    createProductSettings({ coins_100: liveCoinsListings }),
    createFakeStoreAccess({ playOneTimeProductsClient: playStore.client }),
  );

  assert.ok(surfacePlan != null);
  assert.deepEqual(surfacePlan.changes, [
    { field: 'coins_100.state', live: 'DRAFT', planned: 'ACTIVE' },
  ]);

  await surfacePlan.applyChanges();

  assert.equal(playStore.calls.at(-1), 'activate coins_100 buy');
});

test('a product that was taken off sale on purpose stays off sale', async function keepInactiveProduct(): Promise<void> {
  const inactiveCoinsProduct = {
    ...liveCoinsProduct,
    purchaseOptions: [{ ...liveCoinsProduct.purchaseOptions?.[0], state: 'INACTIVE' }],
  };
  const playStore = createFakePlayStore([inactiveCoinsProduct]);
  const surfacePlan = await playOneTimeProductsSurface.planChanges(
    createProductSettings({ coins_100: liveCoinsListings }),
    createFakeStoreAccess({ playOneTimeProductsClient: playStore.client }),
  );

  assert.deepEqual(surfacePlan?.changes, []);
});

test('a live product without a price gets one and is put on sale', async function activateNewOption(): Promise<void> {
  const playStore = createFakePlayStore([{ ...liveCoinsProduct, purchaseOptions: [] }]);
  const surfacePlan = await playOneTimeProductsSurface.planChanges(
    createProductSettings({ coins_100: liveCoinsListings }),
    createFakeStoreAccess({ playOneTimeProductsClient: playStore.client }),
  );

  assert.ok(surfacePlan != null);
  await surfacePlan.applyChanges();

  assert.equal(playStore.calls.at(-1), 'activate coins_100 buy');
});

test('a one-time product with an amount that is not a price is refused', function rejectAmount(): void {
  assert.throws(
    function parseBadAmount() {
      return parsePlayOneTimeProducts({
        coins_100: { listings: {}, price: { currency: 'USD', amount: '0.9.9' } },
      });
    },
    {
      message:
        'android.oneTimeProducts.coins_100.price.amount must be a number such as 0.99, not 0.9.9.',
    },
  );
});
