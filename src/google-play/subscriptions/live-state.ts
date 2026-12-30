import type { androidpublisher_v3 } from '@googleapis/androidpublisher';
import { listEveryPage, PLAY_PAGE_SIZE } from '#src/google-play/catalog';
import { createAndroidPublisher } from '#src/google-play/client';
import type { Money } from '#src/google-play/subscriptions/settings';

/** The offer launch creates for a base plan's free trial. */
export const FREE_TRIAL_OFFER_ID = 'free-trial';

/** Lists the offers of every base plan of a subscription in one call. */
const EVERY_BASE_PLAN = '-';

export type Subscription = androidpublisher_v3.Schema$Subscription;

export type BasePlan = androidpublisher_v3.Schema$BasePlan;

export type SubscriptionOffer = androidpublisher_v3.Schema$SubscriptionOffer;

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
export interface BasePlanSteps {
  /** New base plans, and ones an earlier sync saved but did not activate. */
  basePlanIdsToActivate: string[];
  pricedBasePlanIds: string[];
  missingTrialBasePlanIds: string[];
  /** Base plans whose free trial an earlier sync created but did not activate. */
  draftTrialBasePlanIds: string[];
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

          if (pageToken != null) {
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

              if (pageToken != null) {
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

export async function listLiveSubscriptions(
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

      if (productId != null) {
        liveSubscriptionsById.set(productId, liveSubscription);
      }
    }

    return subscriptionsPage.data.nextPageToken;
  });

  return liveSubscriptionsById;
}

/** The free-trial offers launch made, across every base plan of a live subscription. */
export async function listLiveTrialOffers(
  client: PlaySubscriptionsClient,
  packageName: string,
  liveSubscription: Subscription | null,
): Promise<SubscriptionOffer[]> {
  const productId = liveSubscription?.productId;

  if (productId == null) {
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
    const trialOffers = (offersPage.data.subscriptionOffers ?? []).filter(
      function isFreeTrialOffer(liveOffer) {
        return liveOffer.offerId == FREE_TRIAL_OFFER_ID;
      },
    );

    liveTrialOffers.push(...trialOffers);

    return offersPage.data.nextPageToken;
  });

  return liveTrialOffers;
}

export function findBasePlan(basePlans: BasePlan[], basePlanId: string): BasePlan | null {
  const basePlan = basePlans.find(function isSameBasePlan(candidate) {
    return candidate.basePlanId == basePlanId;
  });

  return basePlan ?? null;
}
