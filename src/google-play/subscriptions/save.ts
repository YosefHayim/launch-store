import { mergeListings } from '#src/google-play/catalog';
import {
  type PlaySubscriptionsClient,
  findBasePlan,
  type BasePlan,
  FREE_TRIAL_OFFER_ID,
} from '#src/google-play/subscriptions/live-state';
import type { SubscriptionUpsert } from '#src/google-play/subscriptions/changes';
import {
  convertBasePlanPrices,
  type ConvertedBasePlanPrice,
} from '#src/google-play/subscriptions/prices';
import type { PlayBasePlan } from '#src/google-play/subscriptions/settings';

export async function saveSubscription(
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

  for (const basePlanId of basePlanSteps.basePlanIdsToActivate) {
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
      await activateFreeTrialOffer(client, { packageName, productId, basePlanId });
    }
  }

  for (const basePlanId of basePlanSteps.draftTrialBasePlanIds) {
    // biome-ignore lint/performance/noAwaitInLoops: one offer at a time, so a failure stops at a known offer.
    await activateFreeTrialOffer(client, { packageName, productId, basePlanId });
  }
}

/** A new offer starts as a draft; activating it lets new subscribers use it. */
async function activateFreeTrialOffer(
  client: PlaySubscriptionsClient,
  basePlan: { packageName: string; productId: string; basePlanId: string },
): Promise<void> {
  await client.monetization.subscriptions.basePlans.offers.activate({
    ...basePlan,
    offerId: FREE_TRIAL_OFFER_ID,
    requestBody: {},
  });
}

/** Keeps the live base plans as they are, except new ones and ones with a converted price. */
function mergeBasePlans(
  liveBasePlans: BasePlan[],
  plannedBasePlans: Record<string, PlayBasePlan>,
  convertedPricesByBasePlanId: Map<string, ConvertedBasePlanPrice>,
): BasePlan[] {
  const basePlansToSave = liveBasePlans.map(function setConvertedPrice(liveBasePlan) {
    const convertedPrice = convertedPricesByBasePlanId.get(liveBasePlan.basePlanId ?? '');

    if (convertedPrice == null) {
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

/** Creates a free first phase for new subscribers in every region of the base plan, as a draft. */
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

      if (regionCode == null) {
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
}
