// Google Play subscriptions that launch keeps in line with launch.config.ts: per product ID,
// the listing per language and its auto-renewing base plans, each with a period, a price and
// an optional free trial. Launch creates what is missing and sets changed prices for new
// subscribers only; current subscribers keep their price. It never deletes a subscription,
// a base plan or an offer, and never edits an offer.

import type { androidpublisher_v3 } from '@googleapis/androidpublisher';

import {
  type ConvertedRegionPrice,
  createMoney,
  describeMoney,
  listConvertedRegionPrices,
  listEveryPage,
  listListingChanges,
  mergeListings,
  type OtherRegionsPrice,
  PLAY_PAGE_SIZE,
  parsePlayListings,
  parsePlayPrice,
  type PlayProductListing,
  type PlayPrice,
  requireOtherRegionsPrice,
  requireRegionsVersion,
} from '#src/google-play/play-catalog';
import { createAndroidPublisher } from '#src/google-play/play-releases';
import type { LaunchSettings } from '#src/settings/launch-settings';
import type {
  StoreAccess,
  StoreChange,
  StoreSurface,
  SurfacePlan,
} from '#src/store-sync/store-surface';
import { requireFields, requireKnownFields, requireString } from '#src/unknown-fields';

const SUBSCRIPTIONS_LABEL = 'android.subscriptions';
const SUBSCRIPTION_FIELDS = ['listings', 'basePlans'] as const;
const BASE_PLAN_FIELDS = ['period', 'price', 'freeTrial'] as const;

/** The offer launch creates for a base plan's free trial. */
const FREE_TRIAL_OFFER_ID = 'free-trial';

/** Lists the offers of every base plan of a subscription in one call. */
const EVERY_BASE_PLAN = '-';

type Subscription = androidpublisher_v3.Schema$Subscription;
type BasePlan = androidpublisher_v3.Schema$BasePlan;
type SubscriptionOffer = androidpublisher_v3.Schema$SubscriptionOffer;
type Money = androidpublisher_v3.Schema$Money;

/** An auto-renewing base plan. period and freeTrial are ISO 8601 durations such as P1M and P1W. */
export interface PlayBasePlan {
  period: string;
  price: PlayPrice;
  freeTrial?: string;
}

export interface PlaySubscription {
  listings: Record<string, PlayProductListing>;
  basePlans: Record<string, PlayBasePlan>;
}

/** Subscriptions per product ID. */
export type PlaySubscriptions = Record<string, PlaySubscription>;

export interface PlaySubscriptionsClient {
  monetization: {
    subscriptions: {
      /** @see https://developers.google.com/android-publisher/api-ref/rest/v3/monetization.subscriptions/list */
      list(subscriptionsPage: {
        packageName: string;
        pageSize: number;
        pageToken: string | undefined;
      }): Promise<{ data: androidpublisher_v3.Schema$ListSubscriptionsResponse }>;

      /** @see https://developers.google.com/android-publisher/api-ref/rest/v3/monetization.subscriptions/patch */
      patch(subscriptionUpsert: {
        packageName: string;
        productId: string;
        allowMissing: boolean;
        'regionsVersion.version': string;
        updateMask: string;
        requestBody: Subscription;
      }): Promise<unknown>;

      basePlans: {
        /** @see https://developers.google.com/android-publisher/api-ref/rest/v3/monetization.subscriptions.basePlans/activate */
        activate(basePlanActivation: {
          packageName: string;
          productId: string;
          basePlanId: string;
          requestBody: androidpublisher_v3.Schema$ActivateBasePlanRequest;
        }): Promise<unknown>;

        offers: {
          /** @see https://developers.google.com/android-publisher/api-ref/rest/v3/monetization.subscriptions.basePlans.offers/list */
          list(offersPage: {
            packageName: string;
            productId: string;
            basePlanId: string;
            pageSize: number;
            pageToken: string | undefined;
          }): Promise<{ data: androidpublisher_v3.Schema$ListSubscriptionOffersResponse }>;

          /** @see https://developers.google.com/android-publisher/api-ref/rest/v3/monetization.subscriptions.basePlans.offers/create */
          create(offerCreation: {
            packageName: string;
            productId: string;
            basePlanId: string;
            offerId: string;
            'regionsVersion.version': string;
            requestBody: SubscriptionOffer;
          }): Promise<unknown>;

          /** @see https://developers.google.com/android-publisher/api-ref/rest/v3/monetization.subscriptions.basePlans.offers/activate */
          activate(offerActivation: {
            packageName: string;
            productId: string;
            basePlanId: string;
            offerId: string;
            requestBody: androidpublisher_v3.Schema$ActivateSubscriptionOfferRequest;
          }): Promise<unknown>;
        };
      };
    };

    /** @see https://developers.google.com/android-publisher/api-ref/rest/v3/monetization/convertRegionPrices */
    convertRegionPrices(priceConversion: {
      packageName: string;
      requestBody: { price: Money };
    }): Promise<{ data: androidpublisher_v3.Schema$ConvertRegionPricesResponse }>;
  };
}

/** The base plan IDs that each save step touches. */
interface BasePlanSteps {
  newBasePlanIds: string[];
  pricedBasePlanIds: string[];
  missingTrialBasePlanIds: string[];
}

/** What one subscription needs: liveSubscription is null when Play does not have it yet. */
interface SubscriptionUpsert {
  productId: string;
  liveSubscription: Subscription | null;
  plannedSubscription: PlaySubscription;
  changes: StoreChange[];
  basePlanSteps: BasePlanSteps;
}

/** A planned price converted by Play for every region. */
interface ConvertedBasePlanPrice {
  regionPrices: ConvertedRegionPrice[];
  otherRegionsPrice: OtherRegionsPrice;
}

/** The converted prices per base plan ID and the regions version they belong to. */
interface SubscriptionPricing {
  convertedPricesByBasePlanId: Map<string, ConvertedBasePlanPrice>;
  regionsVersion: string;
}

export function parsePlaySubscriptions(candidate: unknown): PlaySubscriptions | null {
  const isMissing = candidate == null;

  if (isMissing) {
    return null;
  }

  const subscriptionsById = requireFields(candidate, SUBSCRIPTIONS_LABEL);
  const subscriptions: PlaySubscriptions = {};

  for (const [productId, subscriptionCandidate] of Object.entries(subscriptionsById)) {
    subscriptions[productId] = parseSubscription(
      subscriptionCandidate,
      `${SUBSCRIPTIONS_LABEL}.${productId}`,
    );
  }

  return subscriptions;
}

function parseSubscription(candidate: unknown, label: string): PlaySubscription {
  const subscriptionFields = requireKnownFields(candidate, SUBSCRIPTION_FIELDS, label);
  const basePlansLabel = `${label}.basePlans`;
  const basePlansById = requireFields(subscriptionFields['basePlans'], basePlansLabel);
  const basePlans: Record<string, PlayBasePlan> = {};

  for (const [basePlanId, basePlanCandidate] of Object.entries(basePlansById)) {
    basePlans[basePlanId] = parseBasePlan(basePlanCandidate, `${basePlansLabel}.${basePlanId}`);
  }

  const hasNoBasePlans = Object.keys(basePlans).length == 0;

  if (hasNoBasePlans) {
    throw new Error(`${basePlansLabel} needs at least one base plan.`);
  }

  return {
    listings: parsePlayListings(subscriptionFields['listings'], `${label}.listings`),
    basePlans,
  };
}

function parseBasePlan(candidate: unknown, label: string): PlayBasePlan {
  const basePlanFields = requireKnownFields(candidate, BASE_PLAN_FIELDS, label);
  const basePlan: PlayBasePlan = {
    period: requireString(basePlanFields, 'period', `${label}.period`),
    price: parsePlayPrice(basePlanFields['price'], `${label}.price`),
  };
  const hasFreeTrial = basePlanFields['freeTrial'] != null;

  if (hasFreeTrial) {
    basePlan.freeTrial = requireString(basePlanFields, 'freeTrial', `${label}.freeTrial`);
  }

  return basePlan;
}

export function createPlaySubscriptionsClient(serviceAccountKey: string): PlaySubscriptionsClient {
  const client = createAndroidPublisher(serviceAccountKey);

  // Adapt overloaded SDK methods to the one call shape this CLI uses.
  return {
    monetization: {
      subscriptions: {
        async list(subscriptionsPage) {
          const subscriptionsRequest: androidpublisher_v3.Params$Resource$Monetization$Subscriptions$List =
            { packageName: subscriptionsPage.packageName, pageSize: subscriptionsPage.pageSize };
          const pageToken = subscriptionsPage.pageToken;
          const hasPageToken = pageToken != null;

          if (hasPageToken) {
            subscriptionsRequest.pageToken = pageToken;
          }

          const subscriptionsReply =
            await client.monetization.subscriptions.list(subscriptionsRequest);

          return { data: subscriptionsReply.data };
        },
        async patch(subscriptionUpsert) {
          await client.monetization.subscriptions.patch(subscriptionUpsert);
        },
        basePlans: {
          async activate(basePlanActivation) {
            await client.monetization.subscriptions.basePlans.activate(basePlanActivation);
          },
          offers: {
            async list(offersPage) {
              const offersRequest: androidpublisher_v3.Params$Resource$Monetization$Subscriptions$Baseplans$Offers$List =
                {
                  packageName: offersPage.packageName,
                  productId: offersPage.productId,
                  basePlanId: offersPage.basePlanId,
                  pageSize: offersPage.pageSize,
                };
              const pageToken = offersPage.pageToken;
              const hasPageToken = pageToken != null;

              if (hasPageToken) {
                offersRequest.pageToken = pageToken;
              }

              const offersReply =
                await client.monetization.subscriptions.basePlans.offers.list(offersRequest);

              return { data: offersReply.data };
            },
            async create(offerCreation) {
              await client.monetization.subscriptions.basePlans.offers.create(offerCreation);
            },
            async activate(offerActivation) {
              await client.monetization.subscriptions.basePlans.offers.activate(offerActivation);
            },
          },
        },
      },
      async convertRegionPrices(priceConversion) {
        const conversionReply = await client.monetization.convertRegionPrices(priceConversion);

        return { data: conversionReply.data };
      },
    },
  };
}

export const playSubscriptionsSurface: StoreSurface = {
  name: 'subscriptions',
  store: 'google',
  planChanges: planPlaySubscriptions,
};

async function planPlaySubscriptions(
  settings: LaunchSettings,
  storeAccess: StoreAccess,
): Promise<SurfacePlan | null> {
  const androidApp = settings.android;
  const hasNoAndroidApp = androidApp == null;

  if (hasNoAndroidApp) {
    return null;
  }

  const plannedSubscriptions = androidApp.subscriptions;
  const hasNoPlannedSubscriptions = plannedSubscriptions == null;

  if (hasNoPlannedSubscriptions) {
    return null;
  }

  const packageName = androidApp.packageName;
  const client = await storeAccess.getPlaySubscriptionsClient(packageName);
  const liveSubscriptionsById = await listLiveSubscriptions(client, packageName);
  const subscriptionUpserts: SubscriptionUpsert[] = [];

  for (const [productId, plannedSubscription] of Object.entries(plannedSubscriptions)) {
    const liveSubscription = liveSubscriptionsById.get(productId) ?? null;
    // biome-ignore lint/performance/noAwaitInLoops: one subscription at a time keeps the read order plain.
    const liveTrialOffers = await listLiveTrialOffers(client, packageName, liveSubscription);

    subscriptionUpserts.push(
      createSubscriptionUpsert(productId, liveSubscription, liveTrialOffers, plannedSubscription),
    );
  }

  const filteringChangedUpserts = subscriptionUpserts.filter(
    function isSubscriptionChanged(subscriptionUpsert) {
      return subscriptionUpsert.changes.length > 0;
    },
  );

  async function applyChanges(): Promise<void> {
    for (const subscriptionUpsert of filteringChangedUpserts) {
      // biome-ignore lint/performance/noAwaitInLoops: one subscription at a time, so a failure stops at a known subscription.
      await saveSubscription(client, packageName, subscriptionUpsert);
    }
  }

  return {
    surface: playSubscriptionsSurface.name,
    store: playSubscriptionsSurface.store,
    changes: filteringChangedUpserts.flatMap(function pickChanges(subscriptionUpsert) {
      return subscriptionUpsert.changes;
    }),
    manualBlockers: [],
    applyChanges,
  };
}

async function listLiveSubscriptions(
  client: PlaySubscriptionsClient,
  packageName: string,
): Promise<Map<string, Subscription>> {
  const liveSubscriptionsById = new Map<string, Subscription>();

  await listEveryPage(async function listSubscriptionsPage(pageToken) {
    const subscriptionsPage = await client.monetization.subscriptions.list({
      packageName,
      pageSize: PLAY_PAGE_SIZE,
      pageToken,
    });

    for (const liveSubscription of subscriptionsPage.data.subscriptions ?? []) {
      const productId = liveSubscription.productId;
      const hasProductId = productId != null;

      if (hasProductId) {
        liveSubscriptionsById.set(productId, liveSubscription);
      }
    }

    return subscriptionsPage.data.nextPageToken;
  });

  return liveSubscriptionsById;
}

/** The free-trial offers launch made, across every base plan of a live subscription. */
async function listLiveTrialOffers(
  client: PlaySubscriptionsClient,
  packageName: string,
  liveSubscription: Subscription | null,
): Promise<SubscriptionOffer[]> {
  const productId = liveSubscription?.productId;
  const hasNoLiveSubscription = productId == null;

  if (hasNoLiveSubscription) {
    return [];
  }

  const liveTrialOffers: SubscriptionOffer[] = [];

  await listEveryPage(async function listOffersPage(pageToken) {
    const offersPage = await client.monetization.subscriptions.basePlans.offers.list({
      packageName,
      productId,
      basePlanId: EVERY_BASE_PLAN,
      pageSize: PLAY_PAGE_SIZE,
      pageToken,
    });
    const filteringTrialOffers = (offersPage.data.subscriptionOffers ?? []).filter(
      function isFreeTrialOffer(liveOffer) {
        return liveOffer.offerId == FREE_TRIAL_OFFER_ID;
      },
    );

    liveTrialOffers.push(...filteringTrialOffers);

    return offersPage.data.nextPageToken;
  });

  return liveTrialOffers;
}

function createSubscriptionUpsert(
  productId: string,
  liveSubscription: Subscription | null,
  liveTrialOffers: SubscriptionOffer[],
  plannedSubscription: PlaySubscription,
): SubscriptionUpsert {
  const changes = listListingChanges(
    productId,
    liveSubscription?.listings ?? [],
    plannedSubscription.listings,
  );
  const basePlanSteps: BasePlanSteps = {
    newBasePlanIds: [],
    pricedBasePlanIds: [],
    missingTrialBasePlanIds: [],
  };

  for (const [basePlanId, plannedBasePlan] of Object.entries(plannedSubscription.basePlans)) {
    const fieldPrefix = `${productId}.${basePlanId}`;
    const liveBasePlan = findBasePlan(liveSubscription?.basePlans ?? [], basePlanId);
    const isNewBasePlan = liveBasePlan == null;

    if (isNewBasePlan) {
      changes.push({ field: `${fieldPrefix}.period`, live: null, planned: plannedBasePlan.period });
      basePlanSteps.newBasePlanIds.push(basePlanId);
    } else {
      requireSamePeriod(liveBasePlan, plannedBasePlan, fieldPrefix);
    }

    const livePrice = findLivePrice(liveBasePlan, plannedBasePlan.price.currency);
    const plannedPriceLabel = describeMoney(createMoney(plannedBasePlan.price, fieldPrefix));
    const isPriceChanged = livePrice != plannedPriceLabel;

    if (isPriceChanged) {
      changes.push({ field: `${fieldPrefix}.price`, live: livePrice, planned: plannedPriceLabel });
      basePlanSteps.pricedBasePlanIds.push(basePlanId);
    }

    const plannedTrial = plannedBasePlan.freeTrial;
    const hasPlannedTrial = plannedTrial != null;

    if (!hasPlannedTrial) {
      continue;
    }

    const liveTrialOffer = liveTrialOffers.find(function isBasePlanTrial(liveOffer) {
      return liveOffer.basePlanId == basePlanId;
    });
    const hasNoLiveTrial = liveTrialOffer == null;

    if (hasNoLiveTrial) {
      changes.push({ field: `${fieldPrefix}.freeTrial`, live: null, planned: plannedTrial });
      basePlanSteps.missingTrialBasePlanIds.push(basePlanId);
      continue;
    }

    const liveTrial = liveTrialOffer.phases?.[0]?.duration ?? null;
    const isTrialChanged = liveTrial != plannedTrial;

    if (isTrialChanged) {
      throw new Error(
        `${fieldPrefix}.freeTrial is ${liveTrial} in Play, not ${plannedTrial}. launch does not edit offers: change or delete offer ${FREE_TRIAL_OFFER_ID} in Play Console.`,
      );
    }
  }

  return { productId, liveSubscription, plannedSubscription, changes, basePlanSteps };
}

function findBasePlan(basePlans: BasePlan[], basePlanId: string): BasePlan | null {
  const basePlan = basePlans.find(function isSameBasePlan(candidate) {
    return candidate.basePlanId == basePlanId;
  });

  return basePlan ?? null;
}

/** Play cannot change the billing period of a base plan after it is created. */
function requireSamePeriod(
  liveBasePlan: BasePlan,
  plannedBasePlan: PlayBasePlan,
  fieldPrefix: string,
): void {
  const livePeriod = liveBasePlan.autoRenewingBasePlanType?.billingPeriodDuration ?? null;
  const isPeriodChanged = livePeriod != plannedBasePlan.period;

  if (isPeriodChanged) {
    throw new Error(
      `${fieldPrefix}.period is ${livePeriod} in Play, not ${plannedBasePlan.period}. Play cannot change a base plan period: add a new base plan instead.`,
    );
  }
}

/**
 * The live price in a region that charges the planned currency. Other regions hold
 * converted prices that move with exchange rates, so they are not compared.
 */
function findLivePrice(liveBasePlan: BasePlan | null, currency: string): string | null {
  const basePlanRegion = (liveBasePlan?.regionalConfigs ?? []).find(
    function isPlannedCurrency(basePlanRegion) {
      return basePlanRegion.price?.currencyCode == currency;
    },
  );
  const livePrice = basePlanRegion?.price;
  const hasLivePrice = livePrice != null;

  if (!hasLivePrice) {
    return null;
  }

  return describeMoney(livePrice);
}

async function saveSubscription(
  client: PlaySubscriptionsClient,
  packageName: string,
  subscriptionUpsert: SubscriptionUpsert,
): Promise<void> {
  const { productId, liveSubscription, plannedSubscription, basePlanSteps } = subscriptionUpsert;
  const subscriptionPricing = await convertBasePlanPrices(client, packageName, subscriptionUpsert);
  const basePlansToSave = mergeBasePlans(
    liveSubscription?.basePlans ?? [],
    plannedSubscription.basePlans,
    subscriptionPricing.convertedPricesByBasePlanId,
  );

  await client.monetization.subscriptions.patch({
    packageName,
    productId,
    allowMissing: true,
    'regionsVersion.version': subscriptionPricing.regionsVersion,
    updateMask: 'listings,basePlans',
    requestBody: {
      packageName,
      productId,
      listings: mergeListings(liveSubscription?.listings ?? [], plannedSubscription.listings),
      basePlans: basePlansToSave,
    },
  });

  for (const basePlanId of basePlanSteps.newBasePlanIds) {
    // biome-ignore lint/performance/noAwaitInLoops: one base plan at a time, so a failure stops at a known base plan.
    await client.monetization.subscriptions.basePlans.activate({
      packageName,
      productId,
      basePlanId,
      requestBody: {},
    });
  }

  for (const basePlanId of basePlanSteps.missingTrialBasePlanIds) {
    const freeTrial = plannedSubscription.basePlans[basePlanId]?.freeTrial;
    const savedBasePlan = findBasePlan(basePlansToSave, basePlanId);
    const hasTrialToCreate = freeTrial != null && savedBasePlan != null;

    if (hasTrialToCreate) {
      // biome-ignore lint/performance/noAwaitInLoops: one offer at a time, so a failure stops at a known offer.
      await createFreeTrialOffer(client, packageName, {
        productId,
        basePlan: savedBasePlan,
        freeTrial,
        regionsVersion: subscriptionPricing.regionsVersion,
      });
    }
  }
}

/**
 * Converts the planned price of each new or changed base plan for every region. Saving
 * needs a regions version even when no price changed, so the first base plan's price is
 * converted then only to read the current version.
 */
async function convertBasePlanPrices(
  client: PlaySubscriptionsClient,
  packageName: string,
  subscriptionUpsert: SubscriptionUpsert,
): Promise<SubscriptionPricing> {
  const { productId, plannedSubscription, basePlanSteps } = subscriptionUpsert;
  const label = `subscription ${productId}`;
  const convertedPricesByBasePlanId = new Map<string, ConvertedBasePlanPrice>();
  let regionsVersion: string | null = null;

  for (const basePlanId of basePlanSteps.pricedBasePlanIds) {
    const plannedPrice = plannedSubscription.basePlans[basePlanId]?.price;
    const hasNoPlannedPrice = plannedPrice == null;

    if (hasNoPlannedPrice) {
      continue;
    }

    // biome-ignore lint/performance/noAwaitInLoops: one conversion at a time keeps the regions version in order.
    const priceConversion = await client.monetization.convertRegionPrices({
      packageName,
      requestBody: { price: createMoney(plannedPrice, label) },
    });

    convertedPricesByBasePlanId.set(basePlanId, {
      regionPrices: listConvertedRegionPrices(priceConversion.data),
      otherRegionsPrice: requireOtherRegionsPrice(priceConversion.data, label),
    });
    regionsVersion = requireRegionsVersion(priceConversion.data.regionVersion?.version, label);
  }

  const convertedRegionsVersion = regionsVersion;
  const hasConvertedRegionsVersion = convertedRegionsVersion != null;

  if (hasConvertedRegionsVersion) {
    return { convertedPricesByBasePlanId, regionsVersion: convertedRegionsVersion };
  }

  const firstBasePlan = Object.values(plannedSubscription.basePlans)[0];
  const hasNoBasePlan = firstBasePlan == null;

  if (hasNoBasePlan) {
    throw new Error(`${SUBSCRIPTIONS_LABEL}.${productId} needs at least one base plan.`);
  }

  const priceConversion = await client.monetization.convertRegionPrices({
    packageName,
    requestBody: { price: createMoney(firstBasePlan.price, label) },
  });

  return {
    convertedPricesByBasePlanId,
    regionsVersion: requireRegionsVersion(priceConversion.data.regionVersion?.version, label),
  };
}

/** Keeps the live base plans as they are, except new ones and ones with a converted price. */
function mergeBasePlans(
  liveBasePlans: BasePlan[],
  plannedBasePlans: Record<string, PlayBasePlan>,
  convertedPricesByBasePlanId: Map<string, ConvertedBasePlanPrice>,
): BasePlan[] {
  const basePlansToSave = liveBasePlans.map(function setConvertedPrice(liveBasePlan) {
    const convertedPrice = convertedPricesByBasePlanId.get(liveBasePlan.basePlanId ?? '');
    const hasNoConvertedPrice = convertedPrice == null;

    if (hasNoConvertedPrice) {
      return liveBasePlan;
    }

    return { ...liveBasePlan, ...createBasePlanPricing(convertedPrice) };
  });

  for (const [basePlanId, plannedBasePlan] of Object.entries(plannedBasePlans)) {
    const convertedPrice = convertedPricesByBasePlanId.get(basePlanId);
    const isNewBasePlan = findBasePlan(liveBasePlans, basePlanId) == null;
    const canAddBasePlan = isNewBasePlan && convertedPrice != null;

    if (canAddBasePlan) {
      basePlansToSave.push({
        basePlanId,
        autoRenewingBasePlanType: { billingPeriodDuration: plannedBasePlan.period },
        ...createBasePlanPricing(convertedPrice),
      });
    }
  }

  return basePlansToSave;
}

/** The converted price for new subscribers in every region, and in regions Play adds later. */
function createBasePlanPricing(convertedPrice: ConvertedBasePlanPrice): BasePlan {
  return {
    regionalConfigs: convertedPrice.regionPrices.map(function makeRegionAvailable(regionPrice) {
      return { ...regionPrice, newSubscriberAvailability: true };
    }),
    otherRegionsConfig: { ...convertedPrice.otherRegionsPrice, newSubscriberAvailability: true },
  };
}

/** The free trial to add to one base plan. */
interface FreeTrialOffer {
  productId: string;
  basePlan: BasePlan;
  freeTrial: string;
  regionsVersion: string;
}

/** Creates a free first phase for new subscribers in every region of the base plan, then activates it. */
async function createFreeTrialOffer(
  client: PlaySubscriptionsClient,
  packageName: string,
  freeTrialOffer: FreeTrialOffer,
): Promise<void> {
  const { productId, basePlan, freeTrial, regionsVersion } = freeTrialOffer;
  const basePlanId = basePlan.basePlanId ?? '';
  const regionCodes = (basePlan.regionalConfigs ?? []).flatMap(
    function pickRegionCode(basePlanRegion) {
      const regionCode = basePlanRegion.regionCode;
      const hasRegionCode = regionCode != null;

      if (!hasRegionCode) {
        return [];
      }

      return [regionCode];
    },
  );

  await client.monetization.subscriptions.basePlans.offers.create({
    packageName,
    productId,
    basePlanId,
    offerId: FREE_TRIAL_OFFER_ID,
    'regionsVersion.version': regionsVersion,
    requestBody: {
      packageName,
      productId,
      basePlanId,
      offerId: FREE_TRIAL_OFFER_ID,
      phases: [
        {
          duration: freeTrial,
          recurrenceCount: 1,
          regionalConfigs: regionCodes.map(function createFreeRegionPhase(regionCode) {
            return { regionCode, free: {} };
          }),
          otherRegionsConfig: { free: {} },
        },
      ],
      regionalConfigs: regionCodes.map(function createRegionAvailability(regionCode) {
        return { regionCode, newSubscriberAvailability: true };
      }),
      otherRegionsConfig: { otherRegionsNewSubscriberAvailability: true },
      targeting: { acquisitionRule: { scope: { thisSubscription: {} } } },
    },
  });
  await client.monetization.subscriptions.basePlans.offers.activate({
    packageName,
    productId,
    basePlanId,
    offerId: FREE_TRIAL_OFFER_ID,
    requestBody: {},
  });
}
