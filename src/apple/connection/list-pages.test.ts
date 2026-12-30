import assert from 'node:assert/strict';
import test from 'node:test';

import { appleAccessibilitySurface } from '#src/apple/accessibility-declarations';
import { getLiveAppClipExperience } from '#src/apple/app-clips/live-state';
import { listEventLocalizations } from '#src/apple/app-events/live-state';
import { findEditableVersion } from '#src/apple/versions/app-versions';
import { appleTestersSurface } from '#src/apple/testflight/testers';
import { listBetaGroupIds } from '#src/apple/testflight/groups';
import type { AppleRequestClient } from '#src/apple/connection/client';
import { getLiveCustomProductPage } from '#src/apple/custom-product-pages/live-state';
import type { AppleDocument, AppleResource } from '#src/apple/connection/documents';
import {
  findLatestVersion,
  type GameCenterKind,
  listGameCenterLocalizations,
} from '#src/apple/game-center/live-state';
import {
  getLiveInAppPurchase,
  listLiveProducts as listLiveInAppPurchases,
} from '#src/apple/in-app-purchases/live-state';
import {
  listLiveCustomCodes,
  listLiveOfferCodes,
  listLiveSubscriptionIds,
} from '#src/apple/offer-codes/live-state';
import { appleAppPriceSurface } from '#src/apple/prices';
import { listVersionLocalizations } from '#src/apple/versions/editing';
import { getStoreStatus } from '#src/apple/versions/store-status';
import {
  getLiveGroup,
  getLiveSubscription,
  listLiveGroupIds,
} from '#src/apple/subscriptions/live-state';
import { listTreatments } from '#src/apple/version-experiments/live-state';
import type { IosAppSettings } from '#src/settings/ios-app';
import { createFakeStoreAccess } from '#src/store-sync/store-access.fake';

const SECOND_PAGE_URL = 'https://api.appstoreconnect.apple.com/second-page';

const demoIosApp: IosAppSettings = {
  name: 'Demo',
  bundleId: 'com.demo.app',
  version: '2.0.0',
  buildNumber: 1,
  scheme: 'Demo',
  projectPath: '.',
};

/** The attributes that make a listed resource recognizable, whatever list it is in. */
const lastResourceAttributes = {
  name: 'last',
  referenceName: 'last',
  productId: 'last',
  locale: 'last',
  customCode: 'last',
  version: 9,
  versionString: '2.0.0',
  appStoreState: 'PREPARE_FOR_SUBMISSION',
  state: 'PREPARE_FOR_SUBMISSION',
};

/** App Store Connect that puts one list on two pages. The wanted resource is on the second page. */
function createTwoPageStore(listPathPart: string, secondPage: AppleDocument): AppleRequestClient {
  return {
    async request(_method: string, path: string): Promise<AppleDocument> {
      if (path == SECOND_PAGE_URL) {
        return secondPage;
      }

      if (path.includes(listPathPart)) {
        return { data: [], links: { next: SECOND_PAGE_URL } };
      }

      if (path.startsWith('/apps?')) {
        return { data: [{ id: 'app-1' }] };
      }

      if (path.includes('?')) {
        return { data: [] };
      }

      return { data: { id: 'single-1', attributes: {} } };
    },
  };
}

const lastResource: AppleResource = { id: 'last-1', attributes: lastResourceAttributes };

const achievements: GameCenterKind = {
  settingsKey: 'achievements',
  displayName: 'achievement',
  types: {
    parent: 'gameCenterAchievements',
    version: 'gameCenterAchievementVersions',
    localization: 'gameCenterAchievementLocalizations',
  },
  versionRelationship: 'achievement',
  detailRelationship: 'gameCenterAchievementsV2',
};

interface TwoPageList {
  listName: string;
  listPathPart: string;
  findOnSecondPage(client: AppleRequestClient): Promise<string | null | undefined>;
}

const twoPageLists: TwoPageList[] = [
  {
    listName: 'TestFlight groups',
    listPathPart: '/betaGroups?',
    async findOnSecondPage(client) {
      const groupIds = await listBetaGroupIds(client, 'app-1');

      return groupIds.get('last');
    },
  },
  {
    listName: 'App Store versions',
    listPathPart: '/appStoreVersions?',
    async findOnSecondPage(client) {
      const version = await findEditableVersion(client, 'app-1', '2.0.0');

      return version?.id;
    },
  },
  {
    listName: 'version localizations',
    listPathPart: '/appStoreVersionLocalizations?',
    async findOnSecondPage(client) {
      const localizations = await listVersionLocalizations(client, 'version-1');

      return localizations.get('last')?.id;
    },
  },
  {
    listName: 'App Clip localizations',
    listPathPart: '/appClipDefaultExperienceLocalizations?',
    async findOnSecondPage(client) {
      const experienceClient: AppleRequestClient = {
        async request(method, path) {
          if (path.includes('/appClipDefaultExperience?')) {
            return { data: { id: 'experience-1' } };
          }

          return client.request(method, path);
        },
      };
      const appClipExperience = await getLiveAppClipExperience(experienceClient, 'version-1');

      return appClipExperience.localizations.get('last')?.id;
    },
  },
  {
    listName: 'in-app event localizations',
    listPathPart: '/localizations?',
    async findOnSecondPage(client) {
      const localizations = await listEventLocalizations(client, 'event-1');

      return localizations.get('last')?.id;
    },
  },
  {
    listName: 'product page versions',
    listPathPart: '/appCustomProductPageVersions?',
    async findOnSecondPage(client) {
      const livePage = await getLiveCustomProductPage(client, { id: 'page-1', attributes: {} });

      return livePage.version?.id;
    },
  },
  {
    listName: 'experiment treatments',
    listPathPart: '/appStoreVersionExperimentTreatments?',
    async findOnSecondPage(client) {
      const treatments = await listTreatments(client, 'experiment-1');

      return treatments.get('last')?.id;
    },
  },
  {
    listName: 'Game Center versions',
    listPathPart: '/versions?',
    async findOnSecondPage(client) {
      const latestVersion = await findLatestVersion(client, achievements, 'achievement-1');

      return latestVersion?.id;
    },
  },
  {
    listName: 'Game Center localizations',
    listPathPart: '/localizations?',
    async findOnSecondPage(client) {
      const localizations = await listGameCenterLocalizations(client, achievements, 'version-1');

      return localizations.get('last')?.id;
    },
  },
  {
    listName: 'in-app purchases',
    listPathPart: '/inAppPurchasesV2?',
    async findOnSecondPage(client) {
      const liveProducts = await listLiveInAppPurchases(client, 'app-1', ['last']);

      return liveProducts.get('last')?.id;
    },
  },
  {
    listName: 'subscription groups',
    listPathPart: '/subscriptionGroups?',
    async findOnSecondPage(client) {
      const groupIds = await listLiveGroupIds(client, 'app-1');

      return groupIds.get('last');
    },
  },
  {
    listName: 'subscriptions of a group',
    listPathPart: '/subscriptions?',
    async findOnSecondPage(client) {
      const liveGroup = await getLiveGroup(client, 'group-1');

      return liveGroup?.subscriptionsByProductId.get('last')?.id;
    },
  },
  {
    listName: 'subscription group localizations',
    listPathPart: '/subscriptionGroupLocalizations?',
    async findOnSecondPage(client) {
      const liveGroup = await getLiveGroup(client, 'group-1');

      return liveGroup?.localizationsByLocale.get('last')?.id;
    },
  },
  {
    listName: 'offer codes',
    listPathPart: '/offerCodes?',
    async findOnSecondPage(client) {
      const offerCodes = await listLiveOfferCodes(client, 'subscription-1', {
        territory: 'USA',
        amount: '0.99',
      });

      return offerCodes.get('last')?.id;
    },
  },
];

for (const { listName, listPathPart, findOnSecondPage } of twoPageLists) {
  test(`${listName} on the second page are found`, async function readSecondPage(): Promise<void> {
    const client = createTwoPageStore(listPathPart, { data: [lastResource] });

    assert.equal(await findOnSecondPage(client), 'last-1');
  });
}

test('a subscription in a group on the second page keeps its id for offer codes', async function findGroupOnSecondPage(): Promise<void> {
  const client: AppleRequestClient = {
    async request(_method, path) {
      if (path == SECOND_PAGE_URL) {
        return { data: [{ id: 'group-9' }] };
      }

      if (path.startsWith('/subscriptionGroups/group-9/subscriptions?')) {
        return { data: [lastResource] };
      }

      return { data: [], links: { next: SECOND_PAGE_URL } };
    },
  };
  const subscriptionIds = await listLiveSubscriptionIds(client, 'app-1');

  assert.equal(subscriptionIds.get('last'), 'last-1');
});

test('custom offer codes on the second page are found', async function readCustomCodes(): Promise<void> {
  const client = createTwoPageStore('/customCodes?', { data: [lastResource] });
  const [customCode] = await listLiveCustomCodes(client, 'offer-code-1');

  assert.equal(customCode?.[0], 'last');
});

test('the store status shows the wanted version from the second page', async function readStatus(): Promise<void> {
  const client = createTwoPageStore('/appStoreVersions?', { data: [lastResource] });
  const storeStatus = await getStoreStatus(client, 'app-1', '2.0.0');

  assert.equal(storeStatus.version, '2.0.0');
});

test('a tester on the second page is not invited again', async function skipKnownTester(): Promise<void> {
  const client: AppleRequestClient = {
    async request(_method, path) {
      if (path == SECOND_PAGE_URL) {
        return { data: [{ id: 'tester-201', attributes: { email: 'dana@demo.app' } }] };
      }

      if (path.startsWith('/apps?')) {
        return { data: [{ id: 'app-1' }] };
      }

      if (path.includes('/betaGroups?')) {
        return { data: [{ id: 'group-1', attributes: { name: 'Friends' } }] };
      }

      return { data: [], links: { next: SECOND_PAGE_URL } };
    },
  };
  const surfacePlan = await appleTestersSurface.planChanges(
    {
      name: 'Demo',
      projectPath: '.',
      ios: { ...demoIosApp, testers: { Friends: ['dana@demo.app'] } },
    },
    createFakeStoreAccess({ appleClient: client }),
  );

  assert.deepEqual(surfacePlan?.changes, []);
});

test('a published accessibility answer on the second page is not published again', async function readDeclarations(): Promise<void> {
  const client = createTwoPageStore('/accessibilityDeclarations?', {
    data: [
      {
        id: 'declaration-1',
        attributes: { deviceFamily: 'IPHONE', state: 'PUBLISHED', supportsVoiceover: true },
      },
    ],
  });
  const surfacePlan = await appleAccessibilitySurface.planChanges(
    {
      name: 'Demo',
      projectPath: '.',
      ios: { ...demoIosApp, accessibility: { IPHONE: ['supportsVoiceover'] } },
    },
    createFakeStoreAccess({ appleClient: client }),
  );

  assert.deepEqual(surfacePlan?.changes, []);
});

/** A price on the second page, whose amount Apple sends in that page's included list. */
function createPricePage(pricePointRelationship: string, pricePointType: string): AppleDocument {
  return {
    data: [
      {
        id: 'price-201',
        attributes: { startDate: '2026-01-01' },
        relationships: { [pricePointRelationship]: { data: { id: 'point-499' } } },
      },
    ],
    included: [{ type: pricePointType, id: 'point-499', attributes: { customerPrice: '4.99' } }],
  };
}

test('an app price on the second page counts as the live price', async function readAppPrice(): Promise<void> {
  const client = createTwoPageStore(
    '/manualPrices?',
    createPricePage('appPricePoint', 'appPricePoints'),
  );
  const surfacePlan = await appleAppPriceSurface.planChanges(
    {
      name: 'Demo',
      projectPath: '.',
      ios: { ...demoIosApp, price: { territory: 'USA', amount: '4.99' } },
    },
    createFakeStoreAccess({ appleClient: client }),
  );

  assert.deepEqual(surfacePlan?.changes, []);
});

test('an in-app purchase price on the second page counts as the live price', async function readProductPrice(): Promise<void> {
  const client = createTwoPageStore(
    '/manualPrices?',
    createPricePage('inAppPurchasePricePoint', 'inAppPurchasePricePoints'),
  );
  const liveProduct = await getLiveInAppPurchase({
    client,
    liveSummary: { id: 'product-1', referenceName: 'Coins', type: 'CONSUMABLE' },
    productId: 'coins',
    plannedProduct: {
      type: 'CONSUMABLE',
      referenceName: 'Coins',
      localizations: {},
      price: { territory: 'USA', amount: '4.99' },
    },
  });

  assert.equal(liveProduct?.livePrice, '4.99');
});

test('the newest subscription price is used when it is on the second page', async function readSubscriptionPrice(): Promise<void> {
  const client = createTwoPageStore(
    '/prices?',
    createPricePage('subscriptionPricePoint', 'subscriptionPricePoints'),
  );
  const liveSubscription = await getLiveSubscription(
    client,
    { id: 'subscription-1', referenceName: 'Monthly', period: 'ONE_MONTH' },
    {
      referenceName: 'Monthly',
      period: 'ONE_MONTH',
      localizations: {},
      price: { territory: 'USA', amount: '4.99' },
      introductoryOffer: null,
    },
  );

  assert.equal(liveSubscription?.livePrice, '4.99');
});
