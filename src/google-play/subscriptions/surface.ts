// Google Play subscriptions that launch keeps in line with launch.config.ts: per product ID,
// the listing per language and its auto-renewing base plans, each with a period, a price and
// an optional free trial. Launch creates what is missing and sets changed prices for new
// subscribers only; current subscribers keep their price. It never deletes a subscription,
// a base plan or an offer, and never edits an offer.

import type { LaunchSettings } from '#src/settings/launch-settings';
import type { StoreAccess, StoreSurface, SurfacePlan } from '#src/store-sync/store-surface';
import {
  listLiveSubscriptions,
  listLiveTrialOffers,
} from '#src/google-play/subscriptions/live-state';
import {
  type SubscriptionUpsert,
  createSubscriptionUpsert,
} from '#src/google-play/subscriptions/changes';
import { saveSubscription } from '#src/google-play/subscriptions/save';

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

  if (androidApp == null) {
    return null;
  }

  const plannedSubscriptions = androidApp.subscriptions;

  if (plannedSubscriptions == null) {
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
      createSubscriptionUpsert({
        productId,
        liveSubscription,
        liveTrialOffers,
        plannedSubscription,
      }),
    );
  }

  const changedSubscriptions = subscriptionUpserts.filter(
    function isSubscriptionChanged(subscriptionUpsert) {
      return subscriptionUpsert.changes.length > 0;
    },
  );

  async function applyChanges(): Promise<void> {
    for (const subscriptionUpsert of changedSubscriptions) {
      // biome-ignore lint/performance/noAwaitInLoops: one subscription at a time, so a failure stops at a known subscription.
      await saveSubscription(client, packageName, subscriptionUpsert);
    }
  }

  return {
    surface: playSubscriptionsSurface.name,
    store: playSubscriptionsSurface.store,
    changes: changedSubscriptions.flatMap(function pickChanges(subscriptionUpsert) {
      return subscriptionUpsert.changes;
    }),
    manualBlockers: [],
    applyChanges,
  };
}
