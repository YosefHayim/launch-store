import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { createAppleReply, createTestAppleCredentials } from '#src/apple/connection/apple-api.fake';
import { AppleClient } from '#src/apple/connection/client';
import { appleOfferCodesSurface } from '#src/apple/offer-codes/surface';
import {
  parseAppleSubscriptionGroups,
  type SubscriptionOfferCode,
  type SubscriptionOfferCodes,
} from '#src/apple/subscriptions/settings';
import type { IosAppSettings } from '#src/settings/ios-app';
import type { LaunchSettings } from '#src/settings/launch-settings';
import type { StoreAccess } from '#src/store-sync/store-surface';
import { createFakeStoreAccess } from '#src/store-sync/store-access.fake';
import { parseDocument } from '#src/unknown-fields';

interface SentAppleChange {
  route: string;
  sentDocument: unknown;
}

const WINBACK_TERMS: SubscriptionOfferCode = {
  customerEligibilities: ['EXPIRED', 'EXISTING'],
  offerEligibility: 'STACK_WITH_INTRO_OFFERS',
  mode: 'PAY_AS_YOU_GO',
  duration: 'ONE_MONTH',
  periods: 3,
  amount: '0.99',
  customCodes: { COMEBACK: { count: 500, expires: '2027-01-31' } },
};

const WINBACK_OFFER: SubscriptionOfferCodes = { winback: WINBACK_TERMS };

const LIVE_WINBACK_OFFER = {
  type: 'subscriptionOfferCodes',
  id: 'code-live',
  attributes: {
    name: 'winback',
    customerEligibilities: ['EXISTING', 'EXPIRED'],
    offerEligibility: 'STACK_WITH_INTRO_OFFERS',
    offerMode: 'PAY_AS_YOU_GO',
    duration: 'ONE_MONTH',
    numberOfPeriods: 3,
  },
};

const LIVE_SUBSCRIPTION = {
  type: 'subscriptions',
  id: 'sub-1',
  attributes: { productId: 'com.demo.pro.monthly' },
};

function createOfferCodeSettings(offerCodes: SubscriptionOfferCodes | null): LaunchSettings {
  const iosApp: IosAppSettings = {
    name: 'Demo',
    bundleId: 'com.demo.app',
    version: '1.0.0',
    buildNumber: 1,
    scheme: 'Demo',
    projectPath: '.',
    subscriptionGroups: {
      Pro: {
        localizations: { 'en-US': { name: 'Pro' } },
        subscriptions: {
          'com.demo.pro.monthly': {
            referenceName: 'Pro monthly',
            period: 'ONE_MONTH',
            localizations: { 'en-US': { name: 'Pro', description: 'All features' } },
            price: { territory: 'USA', amount: '9.99' },
            introductoryOffer: null,
          },
        },
      },
    },
  };
  const hasOfferCodes = offerCodes != null;
  const plannedSubscription =
    iosApp.subscriptionGroups?.['Pro']?.subscriptions['com.demo.pro.monthly'] ?? null;
  const canAddOfferCodes = hasOfferCodes && plannedSubscription != null;

  if (canAddOfferCodes) {
    plannedSubscription.offerCodes = offerCodes;
  }

  return { name: 'Demo', projectPath: '.', ios: iosApp };
}

describe('Apple subscription offer codes', function describeAppleOfferCodes() {
  let liveSubscriptions: unknown[];
  let liveOfferCodes: unknown[];
  let liveOfferPrices: unknown[];
  let liveCustomCodes: unknown[];
  let appleFetch: ReturnType<typeof mock.fn<typeof fetch>>;
  let storeAccess: StoreAccess;

  beforeEach(function createAppleStoreAccess() {
    liveSubscriptions = [LIVE_SUBSCRIPTION];
    liveOfferCodes = [];
    liveOfferPrices = [];
    liveCustomCodes = [];
    appleFetch = mock.fn<typeof fetch>(
      async function replyLikeAppStoreConnect(requestTarget, init) {
        const url = new URL(String(requestTarget));
        const route = `${init?.method ?? 'GET'} ${url.pathname}`;

        switch (route) {
          case 'GET /v1/apps':
            return createAppleReply({
              data: [{ type: 'apps', id: 'app-1', attributes: { bundleId: 'com.demo.app' } }],
            });
          case 'GET /v1/apps/app-1/subscriptionGroups':
            return createAppleReply({
              data: [{ type: 'subscriptionGroups', id: 'group-1', attributes: {} }],
            });
          case 'GET /v1/subscriptionGroups/group-1/subscriptions':
            return createAppleReply({ data: liveSubscriptions });
          case 'GET /v1/subscriptions/sub-1/offerCodes':
            return createAppleReply({ data: liveOfferCodes });
          case 'GET /v1/subscriptionOfferCodes/code-live/prices':
            return createAppleReply({
              data: liveOfferPrices,
              included: [
                {
                  type: 'subscriptionPricePoints',
                  id: 'pp-usa-099',
                  attributes: { customerPrice: '0.99' },
                },
              ],
            });
          case 'GET /v1/subscriptionOfferCodes/code-live/customCodes':
            return createAppleReply({ data: liveCustomCodes });
          case 'GET /v1/subscriptions/sub-1/pricePoints':
            return createAppleReply({
              data: [
                {
                  type: 'subscriptionPricePoints',
                  id: 'pp-usa-099',
                  attributes: { customerPrice: '0.99' },
                },
                {
                  type: 'subscriptionPricePoints',
                  id: 'pp-usa-999',
                  attributes: { customerPrice: '9.99' },
                },
              ],
            });
          case 'GET /v1/subscriptionPricePoints/pp-usa-099/equalizations':
          case 'GET /v1/subscriptionPricePoints/pp-usa-999/equalizations':
            return createAppleReply({
              data: [
                {
                  type: 'subscriptionPricePoints',
                  id: 'pp-gbr',
                  relationships: { territory: { data: { type: 'territories', id: 'GBR' } } },
                },
              ],
            });
          case 'POST /v1/subscriptionOfferCodes':
            return createAppleReply(
              { data: { type: 'subscriptionOfferCodes', id: 'code-new', attributes: {} } },
              201,
            );
          case 'POST /v1/subscriptionOfferCodeCustomCodes':
            return createAppleReply(
              {
                data: {
                  type: 'subscriptionOfferCodeCustomCodes',
                  id: 'custom-new',
                  attributes: {},
                },
              },
              201,
            );
          default:
            return createAppleReply({ errors: [{ detail: `Unexpected ${route}` }] }, 404);
        }
      },
    );
    storeAccess = createFakeStoreAccess({
      appleClient: new AppleClient(createTestAppleCredentials(), {
        fetchImpl: appleFetch,
        maxRetries: 0,
      }),
    });
  });

  afterEach(function resetMocks() {
    mock.reset();
  });

  function listSentChanges(): SentAppleChange[] {
    const sentChanges: SentAppleChange[] = [];

    for (const call of appleFetch.mock.calls) {
      const [requestTarget, init] = call.arguments;
      const method = init?.method ?? 'GET';
      const isRead = method == 'GET';

      if (isRead) {
        continue;
      }

      const url = new URL(String(requestTarget));
      let sentDocument: unknown = null;
      const sentDocumentString = init?.body;
      const hasSentDocument = sentDocumentString != null;

      if (hasSentDocument) {
        sentDocument = parseDocument(String(sentDocumentString), 'sent document');
      }

      sentChanges.push({ route: `${method} ${url.pathname}`, sentDocument });
    }

    return sentChanges;
  }

  it('skips the surface when no subscription has offer codes', async function skipUndeclaredOfferCodes() {
    const surfacePlan = await appleOfferCodesSurface.planChanges(
      createOfferCodeSettings(null),
      storeAccess,
    );

    assert.equal(surfacePlan, null);
    assert.equal(appleFetch.mock.callCount(), 0);
  });

  it('creates a paid offer code with a price in every territory and its custom code', async function createPaidOfferCode() {
    const surfacePlan = await appleOfferCodesSurface.planChanges(
      createOfferCodeSettings(WINBACK_OFFER),
      storeAccess,
    );

    assert.ok(surfacePlan != null);
    assert.deepEqual(surfacePlan.changes, [
      {
        field: 'com.demo.pro.monthly.offerCodes.winback',
        live: null,
        planned: 'EXISTING,EXPIRED STACK_WITH_INTRO_OFFERS PAY_AS_YOU_GO ONE_MONTH x3 at 0.99',
      },
      {
        field: 'com.demo.pro.monthly.offerCodes.winback.customCodes.COMEBACK',
        live: null,
        planned: '500 codes until 2027-01-31',
      },
    ]);

    await surfacePlan.applyChanges();

    assert.deepEqual(listSentChanges(), [
      {
        route: 'POST /v1/subscriptionOfferCodes',
        sentDocument: {
          data: {
            type: 'subscriptionOfferCodes',
            attributes: {
              name: 'winback',
              customerEligibilities: ['EXPIRED', 'EXISTING'],
              offerEligibility: 'STACK_WITH_INTRO_OFFERS',
              offerMode: 'PAY_AS_YOU_GO',
              duration: 'ONE_MONTH',
              numberOfPeriods: 3,
            },
            relationships: {
              subscription: { data: { type: 'subscriptions', id: 'sub-1' } },
              prices: {
                data: [
                  { type: 'subscriptionOfferCodePrices', id: '${offerCodePrice-USA}' },
                  { type: 'subscriptionOfferCodePrices', id: '${offerCodePrice-GBR}' },
                ],
              },
            },
          },
          included: [
            {
              type: 'subscriptionOfferCodePrices',
              id: '${offerCodePrice-USA}',
              relationships: {
                territory: { data: { type: 'territories', id: 'USA' } },
                subscriptionPricePoint: {
                  data: { type: 'subscriptionPricePoints', id: 'pp-usa-099' },
                },
              },
            },
            {
              type: 'subscriptionOfferCodePrices',
              id: '${offerCodePrice-GBR}',
              relationships: {
                territory: { data: { type: 'territories', id: 'GBR' } },
                subscriptionPricePoint: { data: { type: 'subscriptionPricePoints', id: 'pp-gbr' } },
              },
            },
          ],
        },
      },
      {
        route: 'POST /v1/subscriptionOfferCodeCustomCodes',
        sentDocument: {
          data: {
            type: 'subscriptionOfferCodeCustomCodes',
            attributes: {
              customCode: 'COMEBACK',
              numberOfCodes: 500,
              expirationDate: '2027-01-31',
            },
            relationships: {
              offerCode: { data: { type: 'subscriptionOfferCodes', id: 'code-new' } },
            },
          },
        },
      },
    ]);
  });

  it('names only the territories of a free trial offer code', async function createFreeTrialOfferCode() {
    const surfacePlan = await appleOfferCodesSurface.planChanges(
      createOfferCodeSettings({
        trial: {
          customerEligibilities: ['NEW'],
          offerEligibility: 'REPLACE_INTRO_OFFERS',
          mode: 'FREE_TRIAL',
          duration: 'ONE_MONTH',
          periods: 1,
          amount: null,
          customCodes: null,
        },
      }),
      storeAccess,
    );

    assert.ok(surfacePlan != null);

    await surfacePlan.applyChanges();

    const [offerCodeChange] = listSentChanges();
    assert.deepEqual(offerCodeChange?.sentDocument, {
      data: {
        type: 'subscriptionOfferCodes',
        attributes: {
          name: 'trial',
          customerEligibilities: ['NEW'],
          offerEligibility: 'REPLACE_INTRO_OFFERS',
          offerMode: 'FREE_TRIAL',
          duration: 'ONE_MONTH',
          numberOfPeriods: 1,
        },
        relationships: {
          subscription: { data: { type: 'subscriptions', id: 'sub-1' } },
          prices: {
            data: [
              { type: 'subscriptionOfferCodePrices', id: '${offerCodePrice-USA}' },
              { type: 'subscriptionOfferCodePrices', id: '${offerCodePrice-GBR}' },
            ],
          },
        },
      },
      included: [
        {
          type: 'subscriptionOfferCodePrices',
          id: '${offerCodePrice-USA}',
          relationships: { territory: { data: { type: 'territories', id: 'USA' } } },
        },
        {
          type: 'subscriptionOfferCodePrices',
          id: '${offerCodePrice-GBR}',
          relationships: { territory: { data: { type: 'territories', id: 'GBR' } } },
        },
      ],
    });
  });

  it('adds a missing custom code to a live offer code and keeps the matching ones', async function addCustomCode() {
    liveOfferCodes = [LIVE_WINBACK_OFFER];
    liveOfferPrices = [
      {
        type: 'subscriptionOfferCodePrices',
        id: 'price-usa',
        relationships: {
          subscriptionPricePoint: { data: { type: 'subscriptionPricePoints', id: 'pp-usa-099' } },
        },
      },
    ];
    liveCustomCodes = [
      {
        type: 'subscriptionOfferCodeCustomCodes',
        id: 'custom-live',
        attributes: { customCode: 'COMEBACK', numberOfCodes: 500, expirationDate: '2027-01-31' },
      },
    ];

    const surfacePlan = await appleOfferCodesSurface.planChanges(
      createOfferCodeSettings({
        winback: {
          ...WINBACK_TERMS,
          customCodes: {
            COMEBACK: { count: 500, expires: '2027-01-31' },
            SPRING: { count: 100, expires: null },
          },
        },
      }),
      storeAccess,
    );

    assert.ok(surfacePlan != null);
    assert.deepEqual(surfacePlan.changes, [
      {
        field: 'com.demo.pro.monthly.offerCodes.winback.customCodes.SPRING',
        live: null,
        planned: '100 codes',
      },
    ]);

    await surfacePlan.applyChanges();

    assert.deepEqual(listSentChanges(), [
      {
        route: 'POST /v1/subscriptionOfferCodeCustomCodes',
        sentDocument: {
          data: {
            type: 'subscriptionOfferCodeCustomCodes',
            attributes: { customCode: 'SPRING', numberOfCodes: 100 },
            relationships: {
              offerCode: { data: { type: 'subscriptionOfferCodes', id: 'code-live' } },
            },
          },
        },
      },
    ]);
  });

  it('stops the plan when a live offer code or custom code has other terms', async function rejectChangesAppleCannotMake() {
    liveOfferCodes = [LIVE_WINBACK_OFFER];
    liveOfferPrices = [
      {
        type: 'subscriptionOfferCodePrices',
        id: 'price-usa',
        relationships: {
          subscriptionPricePoint: { data: { type: 'subscriptionPricePoints', id: 'pp-usa-099' } },
        },
      },
    ];

    await assert.rejects(
      appleOfferCodesSurface.planChanges(
        createOfferCodeSettings({ winback: { ...WINBACK_TERMS, periods: 6 } }),
        storeAccess,
      ),
      // Matches the refusal to edit an existing offer code.
      /Apple cannot edit an offer code/,
    );

    liveCustomCodes = [
      {
        type: 'subscriptionOfferCodeCustomCodes',
        id: 'custom-live',
        attributes: { customCode: 'COMEBACK', numberOfCodes: 200, expirationDate: null },
      },
    ];

    await assert.rejects(
      appleOfferCodesSurface.planChanges(createOfferCodeSettings(WINBACK_OFFER), storeAccess),
      // Matches the refusal to edit an existing custom code.
      /Apple cannot edit a custom code/,
    );
    assert.deepEqual(listSentChanges(), []);
  });

  it('finds a subscription that the subscriptions surface creates during the same sync', async function createOfferCodeForNewSubscription() {
    liveSubscriptions = [];

    const surfacePlan = await appleOfferCodesSurface.planChanges(
      createOfferCodeSettings(WINBACK_OFFER),
      storeAccess,
    );

    assert.ok(surfacePlan != null);
    assert.equal(surfacePlan.changes.length, 2);

    liveSubscriptions = [LIVE_SUBSCRIPTION];
    await surfacePlan.applyChanges();

    const sentRoutes = listSentChanges().map(function pickRoute(sentChange) {
      return sentChange.route;
    });
    assert.deepEqual(sentRoutes, [
      'POST /v1/subscriptionOfferCodes',
      'POST /v1/subscriptionOfferCodeCustomCodes',
    ]);
  });

  it('parses offer codes and rejects missing buyers, bad counts and bad dates', function parseOfferCodes() {
    function parseOfferCode(offerCode: Record<string, unknown>): unknown {
      return parseAppleSubscriptionGroups({
        Pro: {
          localizations: { 'en-US': { name: 'Pro' } },
          subscriptions: {
            'com.demo.pro.monthly': {
              referenceName: 'Pro monthly',
              period: 'ONE_MONTH',
              localizations: { 'en-US': { name: 'Pro', description: 'All features' } },
              price: { territory: 'USA', amount: '9.99' },
              offerCodes: { winback: offerCode },
            },
          },
        },
      });
    }

    const plannedOffer = {
      customerEligibilities: ['EXPIRED'],
      offerEligibility: 'STACK_WITH_INTRO_OFFERS',
      mode: 'FREE_TRIAL',
      duration: 'ONE_WEEK',
      periods: 1,
    };

    assert.deepEqual(parseOfferCode(plannedOffer), {
      Pro: {
        localizations: { 'en-US': { name: 'Pro' } },
        subscriptions: {
          'com.demo.pro.monthly': {
            referenceName: 'Pro monthly',
            period: 'ONE_MONTH',
            localizations: { 'en-US': { name: 'Pro', description: 'All features' } },
            price: { territory: 'USA', amount: '9.99' },
            introductoryOffer: null,
            offerCodes: {
              winback: {
                mode: 'FREE_TRIAL',
                duration: 'ONE_WEEK',
                periods: 1,
                amount: null,
                customerEligibilities: ['EXPIRED'],
                offerEligibility: 'STACK_WITH_INTRO_OFFERS',
                customCodes: null,
              },
            },
          },
        },
      },
    });
    assert.throws(
      function parseMissingBuyers() {
        parseOfferCode({ ...plannedOffer, customerEligibilities: [] });
      },
      // Matches the error that asks for at least one kind of buyer.
      /offerCodes\.winback\.customerEligibilities must list NEW, EXISTING, or EXPIRED buyers/,
    );
    assert.throws(
      function parseBadCount() {
        parseOfferCode({ ...plannedOffer, customCodes: { COMEBACK: { count: 0 } } });
      },
      // Matches the error that rejects a code count of 0.
      /customCodes\.COMEBACK\.count must be a whole number above 0/,
    );
    assert.throws(
      function parseBadDate() {
        parseOfferCode({
          ...plannedOffer,
          customCodes: { COMEBACK: { count: 10, expires: 'next week' } },
        });
      },
      // Matches the error that rejects an expiry that is not a date.
      /customCodes\.COMEBACK\.expires must be a date such as 2027-01-31/,
    );
  });
});
