import type { androidpublisher_v3 } from '@googleapis/androidpublisher';
import {
  parsePlayListings,
  parsePlayPrice,
  type PlayProductListing,
  type PlayPrice,
} from '#src/google-play/catalog';
import { requireFields, requireKnownFields, requireString } from '#src/unknown-fields';

export const SUBSCRIPTIONS_LABEL = 'android.subscriptions';

const SUBSCRIPTION_FIELDS = ['listings', 'basePlans'] as const;

const BASE_PLAN_FIELDS = ['period', 'price', 'freeTrial'] as const;

export type Money = androidpublisher_v3.Schema$Money;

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

export function parsePlaySubscriptions(candidate: unknown): PlaySubscriptions | undefined {
  if (candidate == null) {
    return undefined;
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

  if (Object.keys(basePlans).length == 0) {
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

  if (basePlanFields['freeTrial'] != null) {
    basePlan.freeTrial = requireString(basePlanFields, 'freeTrial', `${label}.freeTrial`);
  }

  return basePlan;
}
