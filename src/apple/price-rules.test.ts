import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

import { createDemoAppStore } from '#src/apple/connection/apple-api.fake';
import type { AppleRequestClient } from '#src/apple/connection/client';
import type { AppleDocument } from '#src/apple/connection/documents';
import { appleInAppPurchasesSurface } from '#src/apple/in-app-purchases/surface';
import { appleAppPriceSurface, type ApplePrice } from '#src/apple/prices';
import { appleSubscriptionsSurface } from '#src/apple/subscriptions/surface';
import type { IosAppSettings } from '#src/settings/ios-app';
import { createFakeStoreAccess } from '#src/store-sync/store-access.fake';
import type { StoreSurface, SurfacePlan } from '#src/store-sync/store-surface';

/** One price App Store Connect holds. The dates say when it starts and stops counting. */
interface LivePrice {
  amount: string;
  startDate: string | null;
  endDate: string | null;
}

/** One of the three things that have an Apple price: the app, a product and a subscription. */
interface PricedFeature {
  featureName: string;
  surface: StoreSurface;
  priceField: string;
  pricePointRelationship: string;
  pricePointType: string;
  savedPath: string;
  createPriceSettings(price: ApplePrice): Partial<IosAppSettings>;
}

const pricedFeatures: PricedFeature[] = [
  {
    featureName: 'the app',
    surface: appleAppPriceSurface,
    priceField: 'price',
    pricePointRelationship: 'appPricePoint',
    pricePointType: 'appPricePoints',
    savedPath: '/appPriceSchedules',
    createPriceSettings(price) {
      return { price };
    },
  },
  {
    featureName: 'an in-app purchase',
    surface: appleInAppPurchasesSurface,
    priceField: 'coins.price',
    pricePointRelationship: 'inAppPurchasePricePoint',
    pricePointType: 'inAppPurchasePricePoints',
    savedPath: '/inAppPurchasePriceSchedules',
    createPriceSettings(price) {
      return {
        inAppPurchases: {
          coins: { type: 'CONSUMABLE', referenceName: 'Coins', localizations: {}, price },
        },
      };
    },
  },
  {
    featureName: 'a subscription',
    surface: appleSubscriptionsSurface,
    priceField: 'monthly.price',
    pricePointRelationship: 'subscriptionPricePoint',
    pricePointType: 'subscriptionPricePoints',
    savedPath: '/subscriptionPrices',
    createPriceSettings(price) {
      return {
        subscriptionGroups: {
          Premium: {
            localizations: {},
            subscriptions: {
              monthly: {
                referenceName: 'Monthly',
                period: 'ONE_MONTH',
                localizations: {},
                price,
                introductoryOffer: null,
              },
            },
          },
        },
      };
    },
  },
];

const fullPrice: LivePrice = { amount: '4.99', startDate: null, endDate: null };

/** Apple's price list, with each amount in the included price points, as Apple sends it. */
function createLivePricesDocument(
  pricedFeature: PricedFeature,
  livePrices: LivePrice[],
): AppleDocument {
  return {
    data: livePrices.map(function createPriceResource(livePrice) {
      return {
        id: `price-${livePrice.amount}`,
        attributes: { startDate: livePrice.startDate, endDate: livePrice.endDate },
        relationships: {
          [pricedFeature.pricePointRelationship]: { data: { id: `point-${livePrice.amount}` } },
        },
      };
    }),
    included: livePrices.map(function createPricePoint(livePrice) {
      return {
        type: pricedFeature.pricePointType,
        id: `point-${livePrice.amount}`,
        attributes: { customerPrice: livePrice.amount },
      };
    }),
  };
}

/** The documents of an app that already has the product, the subscription and these prices. */
function pickLiveDocument(path: string, livePricesDocument: AppleDocument): AppleDocument {
  if (path.includes('/manualPrices?') || path.includes('/prices?')) {
    return livePricesDocument;
  }

  if (path.includes('/pricePoints?') || path.includes('/appPricePoints?')) {
    return {
      data: [
        { id: 'tier-499', attributes: { customerPrice: '4.99' } },
        { id: 'tier-999', attributes: { customerPrice: '9.99' } },
      ],
    };
  }

  if (path.includes('/inAppPurchasesV2?')) {
    const attributes = { name: 'Coins', productId: 'coins', inAppPurchaseType: 'CONSUMABLE' };

    return { data: [{ id: 'product-1', attributes }] };
  }

  if (path.includes('/subscriptionGroups?')) {
    return { data: [{ id: 'group-1', attributes: { referenceName: 'Premium' } }] };
  }

  if (path.includes('/subscriptions?')) {
    const attributes = {
      name: 'Monthly',
      productId: 'monthly',
      subscriptionPeriod: 'ONE_MONTH',
    };

    return { data: [{ id: 'subscription-1', attributes }] };
  }

  if (path.includes('?')) {
    return { data: [] };
  }

  return { data: { id: 'schedule-1' } };
}

interface PricePlan {
  surfacePlan: SurfacePlan;
  savedPrices: { path: string; document: string }[];
}

/** Plans the price against the live prices. savedPrices holds what an apply sends later. */
async function planPrice(
  pricedFeature: PricedFeature,
  plannedAmount: string,
  livePrices: LivePrice[],
): Promise<PricePlan> {
  const savedPrices: { path: string; document: string }[] = [];
  const livePricesDocument = createLivePricesDocument(pricedFeature, livePrices);
  const client: AppleRequestClient = createDemoAppStore({
    versions: [],
    async request(method, path, document) {
      if (method == 'GET') {
        return pickLiveDocument(path, livePricesDocument);
      }

      savedPrices.push({ path, document: JSON.stringify(document) });

      return { data: { id: 'saved-1' } };
    },
  });
  const plannedPrice: ApplePrice = { territory: 'USA', amount: plannedAmount };
  const surfacePlan = await pricedFeature.surface.planChanges(
    {
      name: 'Demo',
      projectPath: '.',
      ios: {
        name: 'Demo',
        bundleId: 'com.demo.app',
        version: '1.0.0',
        buildNumber: 1,
        scheme: 'Demo',
        projectPath: '.',
        ...pricedFeature.createPriceSettings(plannedPrice),
      },
    },
    createFakeStoreAccess({ appleClient: client }),
  );

  assert.ok(surfacePlan != null);

  return { surfacePlan, savedPrices };
}

function setTodayToMidJune(testContext: TestContext): void {
  testContext.mock.timers.enable({ apis: ['Date'], now: new Date('2026-06-15T12:00:00.000Z') });
}

for (const pricedFeature of pricedFeatures) {
  const { featureName, priceField, savedPath } = pricedFeature;

  test(`${featureName}: the same amount written differently is not a new price`, async function keepSamePrice(): Promise<void> {
    const { surfacePlan, savedPrices } = await planPrice(pricedFeature, '4.990', [fullPrice]);

    await surfacePlan.applyChanges();

    assert.deepEqual(surfacePlan.changes, []);
    assert.deepEqual(savedPrices, []);
  });

  test(`${featureName}: another amount is shown with the live price and saved with its tier`, async function changePrice(): Promise<void> {
    const { surfacePlan, savedPrices } = await planPrice(pricedFeature, '9.990', [fullPrice]);

    await surfacePlan.applyChanges();

    const [savedPrice] = savedPrices;

    assert.deepEqual(surfacePlan.changes, [
      { field: priceField, live: '4.99 USA', planned: '9.990 USA' },
    ]);
    assert.equal(savedPrices.length, 1);
    assert.equal(savedPrice?.path, savedPath);
    assert.ok(savedPrice.document.includes('"tier-999"'));
  });

  test(`${featureName}: a first price has no live price next to it`, async function setFirstPrice(): Promise<void> {
    const { surfacePlan } = await planPrice(pricedFeature, '4.99', []);

    assert.deepEqual(surfacePlan.changes, [{ field: priceField, live: null, planned: '4.99 USA' }]);
  });

  test(`${featureName}: a price that starts tomorrow does not count yet`, async function skipFuturePrice(testContext): Promise<void> {
    setTodayToMidJune(testContext);

    const tomorrowPrice: LivePrice = { amount: '9.99', startDate: '2026-06-16', endDate: null };
    const { surfacePlan } = await planPrice(pricedFeature, '9.99', [tomorrowPrice, fullPrice]);

    assert.deepEqual(surfacePlan.changes, [
      { field: priceField, live: '4.99 USA', planned: '9.99 USA' },
    ]);
  });

  test(`${featureName}: on the day a new price starts, it counts and the old one does not`, async function replacePrice(testContext): Promise<void> {
    setTodayToMidJune(testContext);

    const oldPrice: LivePrice = { amount: '4.99', startDate: null, endDate: '2026-06-15' };
    const newPrice: LivePrice = { amount: '9.99', startDate: '2026-06-15', endDate: null };
    const oldPriceFirst = await planPrice(pricedFeature, '9.99', [oldPrice, newPrice]);
    const newPriceFirst = await planPrice(pricedFeature, '9.99', [newPrice, oldPrice]);

    assert.deepEqual(oldPriceFirst.surfacePlan.changes, []);
    assert.deepEqual(newPriceFirst.surfacePlan.changes, []);
  });
}

test('the app: an amount Apple does not sell at is refused before the plan is shown', async function refuseAppTier(): Promise<void> {
  const [appPrice] = pricedFeatures;

  assert.ok(appPrice != null);
  await assert.rejects(planPrice(appPrice, '5.55', [fullPrice]), {
    message: 'ios.price: Apple has no 5.55 price in USA. Pick an Apple price tier.',
  });
});

const refusalsByFeature = {
  'an in-app purchase':
    'ios.inAppPurchases.coins.price: Apple has no 5.55 price in USA. Pick an Apple price tier.',
  'a subscription':
    'ios.subscriptionGroups.Premium.subscriptions.monthly.price: Apple has no 5.55 price in USA. Pick an Apple price tier.',
};

for (const [featureName, refusal] of Object.entries(refusalsByFeature)) {
  test(`${featureName}: an amount Apple does not sell at is refused before anything is saved`, async function refuseTier(): Promise<void> {
    const pricedFeature = pricedFeatures.find(function hasFeatureName(candidate) {
      return candidate.featureName == featureName;
    });

    assert.ok(pricedFeature != null);

    const { surfacePlan, savedPrices } = await planPrice(pricedFeature, '5.55', [fullPrice]);

    await assert.rejects(surfacePlan.applyChanges(), { message: refusal });
    assert.deepEqual(savedPrices, []);
  });
}
