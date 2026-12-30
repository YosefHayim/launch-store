import assert from 'node:assert/strict';
import test from 'node:test';

import { createDemoAppStore } from '#src/apple/connection/apple-api.fake';
import type { AppleDocument } from '#src/apple/connection/documents';
import type { AppleRequestClient } from '#src/apple/connection/client';
import { appleSubscriptionsSurface } from '#src/apple/subscriptions/surface';
import {
  parseAppleSubscriptionGroups,
  type AppleSubscription,
} from '#src/apple/subscriptions/settings';
import type { LaunchSettings } from '#src/settings/launch-settings';
import { createFakeStoreAccess } from '#src/store-sync/store-access.fake';
import { requireFields } from '#src/unknown-fields';

interface SentRequest {
  method: string;
  path: string;
  document: unknown;
}

interface FakeAppleStore {
  client: AppleRequestClient;
  sentRequests: SentRequest[];
}

const monthlyPlan: AppleSubscription = {
  referenceName: 'Monthly',
  period: 'ONE_MONTH',
  localizations: { 'en-US': { name: 'Monthly', description: 'Every feature, billed monthly.' } },
  price: { territory: 'USA', amount: '4.99' },
  introductoryOffer: null,
};

const freeWeek = {
  mode: 'FREE_TRIAL',
  duration: 'ONE_WEEK',
  periods: 1,
  amount: null,
} as const;

/** App Store Connect with the Premium group and its monthly plan at 4.99 in the USA. */
const livePremiumDocuments = new Map<string, AppleDocument>([
  [
    '/apps/app-1/subscriptionGroups?',
    {
      data: [
        { type: 'subscriptionGroups', id: 'group-1', attributes: { referenceName: 'Premium' } },
      ],
    },
  ],
  [
    '/subscriptionGroups/group-1/subscriptionGroupLocalizations?',
    {
      data: [
        {
          type: 'subscriptionGroupLocalizations',
          id: 'group-loc-en',
          attributes: { locale: 'en-US', name: 'Premium' },
        },
      ],
    },
  ],
  [
    '/subscriptionGroups/group-1/subscriptions?',
    {
      data: [
        {
          type: 'subscriptions',
          id: 'sub-1',
          attributes: { name: 'Monthly', productId: 'monthly', subscriptionPeriod: 'ONE_MONTH' },
        },
      ],
    },
  ],
  [
    '/subscriptions/sub-1/subscriptionLocalizations?',
    {
      data: [
        {
          type: 'subscriptionLocalizations',
          id: 'sub-loc-en',
          attributes: {
            locale: 'en-US',
            name: 'Monthly',
            description: 'Every feature, billed monthly.',
          },
        },
      ],
    },
  ],
  [
    '/subscriptions/sub-1/prices?filter[territory]=USA&',
    {
      data: [
        {
          type: 'subscriptionPrices',
          id: 'price-1',
          attributes: { startDate: null },
          relationships: {
            subscriptionPricePoint: { data: { type: 'subscriptionPricePoints', id: 'point-499' } },
          },
        },
      ],
      included: [
        { type: 'subscriptionPricePoints', id: 'point-499', attributes: { customerPrice: '4.99' } },
      ],
    },
  ],
  [
    '/subscriptions/sub-1/introductoryOffers?filter[territory]=USA&',
    {
      data: [
        {
          type: 'subscriptionIntroductoryOffers',
          id: 'offer-1',
          attributes: {
            offerMode: 'FREE_TRIAL',
            duration: 'ONE_WEEK',
            numberOfPeriods: 1,
            endDate: null,
          },
        },
      ],
    },
  ],
]);

/** Price tiers and their equal prices, for both a live and a new subscription. */
const pricePointDocuments = new Map<string, AppleDocument>([
  [
    '/pricePoints?filter[territory]=USA&',
    {
      data: [
        { type: 'subscriptionPricePoints', id: 'point-499', attributes: { customerPrice: '4.99' } },
        { type: 'subscriptionPricePoints', id: 'point-999', attributes: { customerPrice: '9.99' } },
      ],
    },
  ],
  [
    '/equalizations?',
    {
      data: [
        {
          type: 'subscriptionPricePoints',
          id: 'point-gbr',
          relationships: { territory: { data: { type: 'territories', id: 'GBR' } } },
        },
      ],
    },
  ],
]);

function createSubscriptionSettings(monthlySubscription: AppleSubscription): LaunchSettings {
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
      subscriptionGroups: {
        Premium: {
          localizations: { 'en-US': { name: 'Premium' } },
          subscriptions: { monthly: monthlySubscription },
        },
      },
    },
  };
}

function pickCreatedId(path: string): string {
  switch (path) {
    case '/subscriptionGroups':
      return 'group-new';
    case '/subscriptions':
      return 'sub-new';
    default:
      return 'created';
  }
}

function createFakeAppleStore(liveDocumentsByPath: Map<string, AppleDocument>): FakeAppleStore {
  const sentRequests: SentRequest[] = [];
  const client = createDemoAppStore({
    versions: [],
    async request(method: string, path: string, document?: unknown): Promise<AppleDocument> {
      const isRead = method == 'GET';

      if (!isRead) {
        sentRequests.push({ method, path, document });

        return { data: { type: 'created', id: pickCreatedId(path), attributes: {} } };
      }

      for (const [livePath, liveDocument] of liveDocumentsByPath) {
        const isLivePath = path.startsWith(livePath);

        if (isLivePath) {
          return liveDocument;
        }
      }

      for (const [pathPart, pricePointDocument] of pricePointDocuments) {
        const isPricePointPath = path.includes(pathPart);

        if (isPricePointPath) {
          return pricePointDocument;
        }
      }

      const isListPath = path.includes('?');

      if (isListPath) {
        return { data: [] };
      }

      throw new Error(`Unexpected GET ${path}`);
    },
  });

  return { client, sentRequests };
}

function listSentPaths(sentRequests: SentRequest[]): string[] {
  return sentRequests.map(function pickSentPath(sentRequest) {
    return `${sentRequest.method} ${sentRequest.path}`;
  });
}

test('subscriptions apply creates a missing group and plan with prices and a free trial in every territory', async function applyNewSubscription(): Promise<void> {
  const appleStore = createFakeAppleStore(new Map());
  const surfacePlan = await appleSubscriptionsSurface.planChanges(
    createSubscriptionSettings({ ...monthlyPlan, introductoryOffer: freeWeek }),
    createFakeStoreAccess({ appleClient: appleStore.client }),
  );

  assert.ok(surfacePlan != null);
  assert.deepEqual(surfacePlan.changes, [
    { field: 'Premium.referenceName', live: null, planned: 'Premium' },
    { field: 'Premium.en-US.name', live: null, planned: 'Premium' },
    { field: 'monthly.referenceName', live: null, planned: 'Monthly' },
    { field: 'monthly.period', live: null, planned: 'ONE_MONTH' },
    { field: 'monthly.en-US.name', live: null, planned: 'Monthly' },
    { field: 'monthly.en-US.description', live: null, planned: 'Every feature, billed monthly.' },
    { field: 'monthly.price', live: null, planned: '4.99 USA' },
    { field: 'monthly.introductoryOffer', live: null, planned: 'FREE_TRIAL ONE_WEEK x1' },
  ]);

  await surfacePlan.applyChanges();

  assert.deepEqual(listSentPaths(appleStore.sentRequests), [
    'POST /subscriptionGroups',
    'POST /subscriptionGroupLocalizations',
    'POST /subscriptions',
    'POST /subscriptionLocalizations',
    'POST /subscriptionPrices',
    'POST /subscriptionPrices',
    'POST /subscriptionIntroductoryOffers',
    'POST /subscriptionIntroductoryOffers',
  ]);
  assert.deepEqual(appleStore.sentRequests[2]?.document, {
    data: {
      type: 'subscriptions',
      attributes: { name: 'Monthly', productId: 'monthly', subscriptionPeriod: 'ONE_MONTH' },
      relationships: { group: { data: { type: 'subscriptionGroups', id: 'group-new' } } },
    },
  });
  assert.deepEqual(appleStore.sentRequests[4]?.document, {
    data: {
      type: 'subscriptionPrices',
      attributes: { startDate: null, preserveCurrentPrice: false },
      relationships: {
        subscription: { data: { type: 'subscriptions', id: 'sub-new' } },
        territory: { data: { type: 'territories', id: 'GBR' } },
        subscriptionPricePoint: { data: { type: 'subscriptionPricePoints', id: 'point-gbr' } },
      },
    },
  });
  assert.deepEqual(appleStore.sentRequests[6]?.document, {
    data: {
      type: 'subscriptionIntroductoryOffers',
      attributes: { duration: 'ONE_WEEK', offerMode: 'FREE_TRIAL', numberOfPeriods: 1 },
      relationships: {
        subscription: { data: { type: 'subscriptions', id: 'sub-new' } },
        territory: { data: { type: 'territories', id: 'GBR' } },
      },
    },
  });
});

test('subscriptions apply sets a changed price in every territory and keeps current subscribers on their price', async function applyPriceChange(): Promise<void> {
  const appleStore = createFakeAppleStore(livePremiumDocuments);
  const surfacePlan = await appleSubscriptionsSurface.planChanges(
    createSubscriptionSettings({ ...monthlyPlan, price: { territory: 'USA', amount: '9.99' } }),
    createFakeStoreAccess({ appleClient: appleStore.client }),
  );

  assert.ok(surfacePlan != null);
  assert.deepEqual(surfacePlan.changes, [
    { field: 'monthly.price', live: '4.99 USA', planned: '9.99 USA' },
  ]);

  await surfacePlan.applyChanges();

  assert.deepEqual(listSentPaths(appleStore.sentRequests), [
    'POST /subscriptionPrices',
    'POST /subscriptionPrices',
  ]);
  // The USA is the country the next sync checks, so its price is saved last.
  assert.deepEqual(appleStore.sentRequests[1]?.document, {
    data: {
      type: 'subscriptionPrices',
      attributes: { startDate: null, preserveCurrentPrice: true },
      relationships: {
        subscription: { data: { type: 'subscriptions', id: 'sub-1' } },
        territory: { data: { type: 'territories', id: 'USA' } },
        subscriptionPricePoint: { data: { type: 'subscriptionPricePoints', id: 'point-999' } },
      },
    },
  });
});

/** A client that fails the given save, the way a lost connection would. */
function failOnSave(
  client: AppleRequestClient,
  savedPath: string,
  failingSave: number,
): AppleRequestClient {
  let saveCount = 0;

  return {
    async request(method, path, document) {
      if (path == savedPath) {
        saveCount += 1;
      }

      if (path == savedPath && saveCount == failingSave) {
        throw new Error('The connection was lost.');
      }

      return client.request(method, path, document);
    },
  };
}

function pickSavedTerritory(sentRequest: SentRequest | undefined): unknown {
  const savedDocument = requireFields(sentRequest?.document, 'saved document');
  const savedResource = requireFields(savedDocument['data'], 'saved resource');
  const relationships = requireFields(savedResource['relationships'], 'relationships');
  const territory = requireFields(relationships['territory'], 'territory');

  return requireFields(territory['data'], 'territory data')['id'];
}

test('a price save that stops halfway leaves the checked country unsaved, so the next sync goes on', async function stopPriceSave(): Promise<void> {
  const appleStore = createFakeAppleStore(livePremiumDocuments);
  const surfacePlan = await appleSubscriptionsSurface.planChanges(
    createSubscriptionSettings({ ...monthlyPlan, price: { territory: 'USA', amount: '9.99' } }),
    createFakeStoreAccess({ appleClient: failOnSave(appleStore.client, '/subscriptionPrices', 2) }),
  );

  assert.ok(surfacePlan != null);
  await assert.rejects(surfacePlan.applyChanges(), { message: 'The connection was lost.' });

  assert.equal(appleStore.sentRequests.length, 1);
  assert.equal(pickSavedTerritory(appleStore.sentRequests[0]), 'GBR');
});

test('a free trial save that stops halfway leaves the checked country unsaved, so the next sync goes on', async function stopOfferSave(): Promise<void> {
  const documentsWithoutOffer = new Map(livePremiumDocuments);

  documentsWithoutOffer.delete('/subscriptions/sub-1/introductoryOffers?filter[territory]=USA&');

  const appleStore = createFakeAppleStore(documentsWithoutOffer);
  const surfacePlan = await appleSubscriptionsSurface.planChanges(
    createSubscriptionSettings({ ...monthlyPlan, introductoryOffer: freeWeek }),
    createFakeStoreAccess({
      appleClient: failOnSave(appleStore.client, '/subscriptionIntroductoryOffers', 2),
    }),
  );

  assert.ok(surfacePlan != null);
  await assert.rejects(surfacePlan.applyChanges(), { message: 'The connection was lost.' });

  assert.equal(appleStore.sentRequests.length, 1);
  assert.equal(pickSavedTerritory(appleStore.sentRequests[0]), 'GBR');
});

/** App Store Connect with the Premium plan and one introductory offer, only in Great Britain. */
function createStoreWithBritishOffer(britishOffer: {
  offerMode: string;
  endDate: string | null;
  pricePointId: string | null;
}): FakeAppleStore {
  const liveDocuments = new Map(livePremiumDocuments);
  const relationships: Record<string, unknown> = {
    territory: { data: { type: 'territories', id: 'GBR' } },
  };

  if (britishOffer.pricePointId != null) {
    relationships['subscriptionPricePoint'] = {
      data: { type: 'subscriptionPricePoints', id: britishOffer.pricePointId },
    };
  }

  liveDocuments.set('/subscriptions/sub-1/introductoryOffers?filter[territory]=USA&', { data: [] });
  liveDocuments.set('/subscriptions/sub-1/introductoryOffers?include=', {
    data: [
      {
        type: 'subscriptionIntroductoryOffers',
        id: 'offer-gbr',
        attributes: {
          offerMode: britishOffer.offerMode,
          duration: 'ONE_WEEK',
          numberOfPeriods: 1,
          endDate: britishOffer.endDate,
        },
        relationships,
      },
    ],
  });

  return createFakeAppleStore(liveDocuments);
}

const paidWeek = { ...freeWeek, mode: 'PAY_UP_FRONT', amount: '4.99' } as const;

for (const { situation, britishOffer, plannedOffer, savedTerritories } of [
  {
    situation: 'a country that already has the free trial is skipped',
    britishOffer: { offerMode: 'FREE_TRIAL', endDate: null, pricePointId: null },
    plannedOffer: freeWeek,
    savedTerritories: ['USA'],
  },
  {
    situation: 'a country whose free trial has ended gets a new one',
    britishOffer: { offerMode: 'FREE_TRIAL', endDate: '2020-01-01', pricePointId: null },
    plannedOffer: freeWeek,
    savedTerritories: ['GBR', 'USA'],
  },
  {
    situation: 'a country that already has the paid offer at the same price is skipped',
    britishOffer: { offerMode: 'PAY_UP_FRONT', endDate: null, pricePointId: 'point-gbr' },
    plannedOffer: paidWeek,
    savedTerritories: ['USA'],
  },
  {
    situation: 'a country with the paid offer at another price is not skipped',
    britishOffer: { offerMode: 'PAY_UP_FRONT', endDate: null, pricePointId: 'point-old' },
    plannedOffer: paidWeek,
    savedTerritories: ['GBR', 'USA'],
  },
]) {
  test(situation, async function saveMissingOffers(): Promise<void> {
    const appleStore = createStoreWithBritishOffer(britishOffer);
    const surfacePlan = await appleSubscriptionsSurface.planChanges(
      createSubscriptionSettings({ ...monthlyPlan, introductoryOffer: plannedOffer }),
      createFakeStoreAccess({ appleClient: appleStore.client }),
    );

    assert.ok(surfacePlan != null);
    await surfacePlan.applyChanges();

    assert.deepEqual(appleStore.sentRequests.map(pickSavedTerritory), savedTerritories);
  });
}

test('subscriptions plan has no changes when App Store Connect matches', async function planMatchingSubscription(): Promise<void> {
  const appleStore = createFakeAppleStore(livePremiumDocuments);
  const surfacePlan = await appleSubscriptionsSurface.planChanges(
    createSubscriptionSettings({ ...monthlyPlan, introductoryOffer: freeWeek }),
    createFakeStoreAccess({ appleClient: appleStore.client }),
  );

  assert.ok(surfacePlan != null);
  assert.deepEqual(surfacePlan.changes, []);
});

test('subscriptions plan rejects a changed introductory offer', async function rejectOfferChange(): Promise<void> {
  const appleStore = createFakeAppleStore(livePremiumDocuments);

  await assert.rejects(
    appleSubscriptionsSurface.planChanges(
      createSubscriptionSettings({
        ...monthlyPlan,
        introductoryOffer: { ...freeWeek, duration: 'TWO_WEEKS' },
      }),
      createFakeStoreAccess({ appleClient: appleStore.client }),
    ),
    {
      message:
        'ios.subscriptionGroups.Premium.subscriptions.monthly.introductoryOffer is FREE_TRIAL TWO_WEEKS x1, but App Store Connect has FREE_TRIAL ONE_WEEK x1. Apple cannot edit an introductory offer; delete it in App Store Connect, then run sync again.',
    },
  );
});

test('subscriptions apply stops before any write when Apple has no such price tier', async function rejectUnknownTier(): Promise<void> {
  const appleStore = createFakeAppleStore(livePremiumDocuments);
  const surfacePlan = await appleSubscriptionsSurface.planChanges(
    createSubscriptionSettings({ ...monthlyPlan, price: { territory: 'USA', amount: '5.55' } }),
    createFakeStoreAccess({ appleClient: appleStore.client }),
  );

  assert.ok(surfacePlan != null);
  await assert.rejects(surfacePlan.applyChanges(), {
    message:
      'ios.subscriptionGroups.Premium.subscriptions.monthly.price: Apple has no 5.55 price in USA. Pick an Apple price tier.',
  });
  assert.deepEqual(appleStore.sentRequests, []);
});

test('parseAppleSubscriptionGroups rejects an amount on a free trial', function rejectFreeTrialAmount(): void {
  assert.throws(
    function parseFreeTrialAmount() {
      return parseAppleSubscriptionGroups({
        Premium: {
          localizations: { 'en-US': { name: 'Premium' } },
          subscriptions: {
            monthly: { ...monthlyPlan, introductoryOffer: { ...freeWeek, amount: '0.99' } },
          },
        },
      });
    },
    {
      message:
        'ios.subscriptionGroups.Premium.subscriptions.monthly.introductoryOffer.amount is not allowed for a FREE_TRIAL.',
    },
  );
});

test('parseAppleSubscriptionGroups rejects a period count that is not a whole number', function rejectPeriodCount(): void {
  assert.throws(
    function parseZeroPeriods() {
      return parseAppleSubscriptionGroups({
        Premium: {
          localizations: { 'en-US': { name: 'Premium' } },
          subscriptions: {
            monthly: { ...monthlyPlan, introductoryOffer: { ...freeWeek, periods: 0 } },
          },
        },
      });
    },
    {
      message:
        'ios.subscriptionGroups.Premium.subscriptions.monthly.introductoryOffer.periods must be a whole number above 0.',
    },
  );
});
