import assert from 'node:assert/strict';
import test from 'node:test';

import type { androidpublisher_v3 } from '@googleapis/androidpublisher';

import {
  parsePlaySubscriptions,
  type PlaySubscription,
  type PlaySubscriptions,
} from '#src/google-play/subscriptions/settings';
import { playSubscriptionsSurface } from '#src/google-play/subscriptions/surface';
import type { PlaySubscriptionsClient } from '#src/google-play/subscriptions/live-state';
import type { LaunchSettings } from '#src/settings/launch-settings';
import { createFakeStoreAccess } from '#src/store-sync/store-access.fake';
import type { SurfacePlan } from '#src/store-sync/store-surface';

function createSubscriptionSettings(subscriptions: PlaySubscriptions): LaunchSettings {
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
      subscriptions,
    },
  };
}

const premiumSubscription: PlaySubscription = {
  listings: { 'en-US': { title: 'Premium', description: 'Every feature.' } },
  basePlans: {
    monthly: { period: 'P1M', price: { currency: 'USD', amount: '4.99' }, freeTrial: 'P1W' },
  },
};

const liveYearlyPlan: androidpublisher_v3.Schema$BasePlan = {
  basePlanId: 'yearly',
  state: 'ACTIVE',
  autoRenewingBasePlanType: { billingPeriodDuration: 'P1Y' },
  regionalConfigs: [
    { regionCode: 'US', price: { currencyCode: 'USD', units: '39', nanos: 990_000_000 } },
  ],
};

const livePremiumSubscription: androidpublisher_v3.Schema$Subscription = {
  packageName: 'com.demo.app',
  productId: 'premium',
  listings: [{ languageCode: 'en-US', title: 'Premium', description: 'Every feature.' }],
  basePlans: [
    {
      basePlanId: 'monthly',
      state: 'ACTIVE',
      autoRenewingBasePlanType: { billingPeriodDuration: 'P1M' },
      regionalConfigs: [
        {
          regionCode: 'DE',
          price: { currencyCode: 'EUR', units: '4', nanos: 490_000_000 },
          newSubscriberAvailability: true,
        },
        {
          regionCode: 'US',
          price: { currencyCode: 'USD', units: '4', nanos: 990_000_000 },
          newSubscriberAvailability: true,
        },
      ],
    },
    liveYearlyPlan,
  ],
};

const liveTrialOffer: androidpublisher_v3.Schema$SubscriptionOffer = {
  productId: 'premium',
  basePlanId: 'monthly',
  offerId: 'free-trial',
  phases: [{ duration: 'P1W', recurrenceCount: 1 }],
};

interface FakePlayStore {
  client: PlaySubscriptionsClient;
  calls: string[];
  savedSubscriptions: androidpublisher_v3.Schema$Subscription[];
  createdOffers: androidpublisher_v3.Schema$SubscriptionOffer[];
}

function createFakePlayStore(
  liveSubscriptions: androidpublisher_v3.Schema$Subscription[],
  liveOffers: androidpublisher_v3.Schema$SubscriptionOffer[],
): FakePlayStore {
  const calls: string[] = [];
  const savedSubscriptions: androidpublisher_v3.Schema$Subscription[] = [];
  const createdOffers: androidpublisher_v3.Schema$SubscriptionOffer[] = [];
  const client: PlaySubscriptionsClient = {
    monetization: {
      subscriptions: {
        async list({ packageName }) {
          calls.push(`list ${packageName}`);

          return { data: { subscriptions: liveSubscriptions } };
        },
        async patch(subscriptionUpsert) {
          calls.push(
            `patch ${subscriptionUpsert.productId} ${subscriptionUpsert['regionsVersion.version']} ${subscriptionUpsert.updateMask}`,
          );
          savedSubscriptions.push(subscriptionUpsert.requestBody);
        },
        basePlans: {
          async activate({ productId, basePlanId }) {
            calls.push(`activate ${productId} ${basePlanId}`);
          },
          offers: {
            async list({ productId, basePlanId }) {
              calls.push(`list offers ${productId} ${basePlanId}`);

              return { data: { subscriptionOffers: liveOffers } };
            },
            async create(offerCreation) {
              calls.push(
                `create offer ${offerCreation.productId} ${offerCreation.basePlanId} ${offerCreation.offerId}`,
              );
              createdOffers.push(offerCreation.requestBody);
            },
            async activate({ productId, basePlanId, offerId }) {
              calls.push(`activate offer ${productId} ${basePlanId} ${offerId}`);
            },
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
                price: { currencyCode: 'USD', units: '5', nanos: 990_000_000 },
              },
            },
            convertedOtherRegionsPrice: {
              usdPrice: { currencyCode: 'USD', units: '5', nanos: 990_000_000 },
              eurPrice: { currencyCode: 'EUR', units: '5', nanos: 490_000_000 },
            },
          },
        };
      },
    },
  };

  return { client, calls, savedSubscriptions, createdOffers };
}

async function planSubscriptions(
  playStore: FakePlayStore,
  plannedSubscription: PlaySubscription,
): Promise<SurfacePlan> {
  const surfacePlan = await playSubscriptionsSurface.planChanges(
    createSubscriptionSettings({ premium: plannedSubscription }),
    createFakeStoreAccess({ playSubscriptionsClient: playStore.client }),
  );

  assert.ok(surfacePlan != null);

  return surfacePlan;
}

test('subscriptions apply creates a missing subscription with its base plan and free trial', async function applyNewSubscription(): Promise<void> {
  const playStore = createFakePlayStore([], []);
  const surfacePlan = await planSubscriptions(playStore, premiumSubscription);

  assert.deepEqual(surfacePlan.changes, [
    { field: 'premium.en-US.title', live: null, planned: 'Premium' },
    { field: 'premium.en-US.description', live: null, planned: 'Every feature.' },
    { field: 'premium.monthly.period', live: null, planned: 'P1M' },
    { field: 'premium.monthly.price', live: null, planned: '4.99 USD' },
    { field: 'premium.monthly.freeTrial', live: null, planned: 'P1W' },
  ]);

  await surfacePlan.applyChanges();

  assert.deepEqual(playStore.calls, [
    'list com.demo.app',
    'convert {"currencyCode":"USD","units":"4","nanos":990000000}',
    'patch premium 2025/03 listings,basePlans',
    'activate premium monthly',
    'create offer premium monthly free-trial',
    'activate offer premium monthly free-trial',
  ]);
  assert.deepEqual(playStore.savedSubscriptions[0]?.basePlans, [
    {
      basePlanId: 'monthly',
      autoRenewingBasePlanType: { billingPeriodDuration: 'P1M' },
      regionalConfigs: [
        {
          regionCode: 'US',
          price: { currencyCode: 'USD', units: '5', nanos: 990_000_000 },
          newSubscriberAvailability: true,
        },
      ],
      otherRegionsConfig: {
        usdPrice: { currencyCode: 'USD', units: '5', nanos: 990_000_000 },
        eurPrice: { currencyCode: 'EUR', units: '5', nanos: 490_000_000 },
        newSubscriberAvailability: true,
      },
    },
  ]);
  assert.deepEqual(playStore.createdOffers[0]?.phases, [
    {
      duration: 'P1W',
      recurrenceCount: 1,
      regionalConfigs: [{ regionCode: 'US', free: {} }],
      otherRegionsConfig: { free: {} },
    },
  ]);
});

const draftPremiumSubscription: androidpublisher_v3.Schema$Subscription = {
  ...livePremiumSubscription,
  basePlans: [{ ...livePremiumSubscription.basePlans?.[0], state: 'DRAFT' }],
};

test('a base plan that is still a draft is shown as a change, put on sale and gets its missing free trial', async function finishDraftPlan(): Promise<void> {
  const playStore = createFakePlayStore([draftPremiumSubscription], []);
  const surfacePlan = await planSubscriptions(playStore, premiumSubscription);

  assert.deepEqual(surfacePlan.changes, [
    { field: 'premium.monthly.state', live: 'DRAFT', planned: 'ACTIVE' },
    { field: 'premium.monthly.freeTrial', live: null, planned: 'P1W' },
  ]);

  await surfacePlan.applyChanges();

  assert.deepEqual(playStore.calls.slice(-3), [
    'activate premium monthly',
    'create offer premium monthly free-trial',
    'activate offer premium monthly free-trial',
  ]);
});

test('a free trial that is still a draft is shown as a change and turned on without a second one', async function activateDraftTrial(): Promise<void> {
  const playStore = createFakePlayStore(
    [livePremiumSubscription],
    [{ ...liveTrialOffer, state: 'DRAFT' }],
  );
  const surfacePlan = await planSubscriptions(playStore, premiumSubscription);

  assert.deepEqual(surfacePlan.changes, [
    { field: 'premium.monthly.freeTrial.state', live: 'DRAFT', planned: 'ACTIVE' },
  ]);

  await surfacePlan.applyChanges();

  assert.equal(playStore.calls.at(-1), 'activate offer premium monthly free-trial');
  assert.deepEqual(playStore.createdOffers, []);
});

test('a base plan that was turned off on purpose stays off', async function keepInactivePlan(): Promise<void> {
  const inactivePremium = {
    ...livePremiumSubscription,
    basePlans: [{ ...livePremiumSubscription.basePlans?.[0], state: 'INACTIVE' }],
  };
  const playStore = createFakePlayStore([inactivePremium], [liveTrialOffer]);
  const surfacePlan = await planSubscriptions(playStore, premiumSubscription);

  assert.deepEqual(surfacePlan.changes, []);
});

test('subscriptions apply converts a changed price and keeps base plans launch does not list', async function applyPriceChange(): Promise<void> {
  const playStore = createFakePlayStore([livePremiumSubscription], [liveTrialOffer]);
  const pricierPremium: PlaySubscription = {
    listings: premiumSubscription.listings,
    basePlans: {
      monthly: { period: 'P1M', price: { currency: 'USD', amount: '5.99' }, freeTrial: 'P1W' },
    },
  };
  const surfacePlan = await planSubscriptions(playStore, pricierPremium);

  assert.deepEqual(surfacePlan.changes, [
    { field: 'premium.monthly.price', live: '4.99 USD', planned: '5.99 USD' },
  ]);

  await surfacePlan.applyChanges();

  assert.deepEqual(playStore.calls, [
    'list com.demo.app',
    'list offers premium -',
    'convert {"currencyCode":"USD","units":"5","nanos":990000000}',
    'patch premium 2025/03 listings,basePlans',
  ]);

  const savedBasePlans = playStore.savedSubscriptions[0]?.basePlans ?? [];

  assert.equal(savedBasePlans[0]?.regionalConfigs?.length, 1);
  assert.equal(savedBasePlans[0]?.state, 'ACTIVE');
  assert.deepEqual(savedBasePlans[1], liveYearlyPlan);
});

test('subscriptions plan has no changes when Play matches launch.config.ts', async function planMatchingSubscription(): Promise<void> {
  const playStore = createFakePlayStore([livePremiumSubscription], [liveTrialOffer]);
  const surfacePlan = await planSubscriptions(playStore, premiumSubscription);

  assert.deepEqual(surfacePlan.changes, []);
});

test('subscriptions plan rejects a changed base plan period', async function rejectChangedPeriod(): Promise<void> {
  const playStore = createFakePlayStore([livePremiumSubscription], [liveTrialOffer]);
  const weeklyPremium: PlaySubscription = {
    listings: premiumSubscription.listings,
    basePlans: { monthly: { period: 'P1W', price: { currency: 'USD', amount: '4.99' } } },
  };

  await assert.rejects(planSubscriptions(playStore, weeklyPremium), {
    message:
      'premium.monthly.period is P1M in Play, not P1W. Play cannot change a base plan period: add a new base plan instead.',
  });
});

test('subscriptions plan rejects a changed free trial', async function rejectChangedTrial(): Promise<void> {
  const playStore = createFakePlayStore([livePremiumSubscription], [liveTrialOffer]);
  const longerTrialPremium: PlaySubscription = {
    listings: premiumSubscription.listings,
    basePlans: {
      monthly: { period: 'P1M', price: { currency: 'USD', amount: '4.99' }, freeTrial: 'P2W' },
    },
  };

  await assert.rejects(planSubscriptions(playStore, longerTrialPremium), {
    message:
      'premium.monthly.freeTrial is P1W in Play, not P2W. launch does not edit offers: change or delete offer free-trial in Play Console.',
  });
});

test('parsePlaySubscriptions rejects unknown fields and a subscription without base plans', function rejectBadSubscriptions(): void {
  assert.throws(
    function parseUnknownField() {
      parsePlaySubscriptions({ premium: { ...premiumSubscription, offers: {} } });
    },
    // Matches the error that names the premium subscription.
    /android\.subscriptions\.premium/,
  );
  assert.throws(
    function parseEmptyBasePlans() {
      parsePlaySubscriptions({
        premium: { listings: premiumSubscription.listings, basePlans: {} },
      });
    },
    {
      message: 'android.subscriptions.premium.basePlans needs at least one base plan.',
    },
  );
  assert.deepEqual(parsePlaySubscriptions({ premium: premiumSubscription }), {
    premium: premiumSubscription,
  });
});
