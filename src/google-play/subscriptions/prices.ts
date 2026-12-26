import {
  type ConvertedRegionPrice,
  createMoney,
  listConvertedRegionPrices,
  type OtherRegionsPrice,
  requireOtherRegionsPrice,
  requireRegionsVersion,
} from '#src/google-play/catalog';
import type { PlaySubscriptionsClient } from '#src/google-play/subscriptions/live-state';
import type { SubscriptionUpsert } from '#src/google-play/subscriptions/changes';
import { SUBSCRIPTIONS_LABEL } from '#src/google-play/subscriptions/settings';

/** A planned price converted by Play for every region. */
export interface ConvertedBasePlanPrice {
  regionPrices: ConvertedRegionPrice[];
  otherRegionsPrice: OtherRegionsPrice;
}

/** The converted prices per base plan ID and the regions version they belong to. */
interface SubscriptionPricing {
  convertedPricesByBasePlanId: Map<string, ConvertedBasePlanPrice>;
  regionsVersion: string;
}

/**
 * Converts the planned price of each new or changed base plan for every region. Saving
 * needs a regions version even when no price changed, so the first base plan's price is
 * converted then only to read the current version.
 */
export async function convertBasePlanPrices(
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

    if (plannedPrice == null) {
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

  if (convertedRegionsVersion != null) {
    return { convertedPricesByBasePlanId, regionsVersion: convertedRegionsVersion };
  }

  const firstBasePlan = Object.values(plannedSubscription.basePlans)[0];

  if (firstBasePlan == null) {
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
