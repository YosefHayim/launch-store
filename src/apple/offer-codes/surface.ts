// Subscription offer codes that launch keeps in line with launch.config.ts: per
// subscription, each offer code by name with its terms and the custom codes buyers type
// to redeem it. Launch creates what is missing. It never deletes anything, and it never
// edits an offer code or a custom code, because Apple only lets you turn them off.

import { findApp } from '#src/apple/apps';
import type { ApplePrice } from '#src/apple/prices';
import type { AppleSubscriptionGroups } from '#src/apple/subscriptions/settings';
import type { LaunchSettings } from '#src/settings/launch-settings';
import type { StoreAccess, StoreSurface, SurfacePlan } from '#src/store-sync/store-surface';
import {
  listLiveSubscriptionIds,
  type LiveOfferCode,
  listLiveOfferCodes,
  listOfferPrices,
  listLiveCustomCodes,
  type PlannedOfferCode,
} from '#src/apple/offer-codes/live-state';
import { listOfferCodeChanges } from '#src/apple/offer-codes/changes';
import { saveOfferCode } from '#src/apple/offer-codes/save';

export const appleOfferCodesSurface: StoreSurface = {
  name: 'offer codes',
  store: 'apple',
  planChanges: planAppleOfferCodes,
};

async function planAppleOfferCodes(
  settings: LaunchSettings,
  storeAccess: StoreAccess,
): Promise<SurfacePlan | null> {
  const iosApp = settings.ios;

  if (iosApp == null) {
    return null;
  }

  const plannedOfferCodes = listPlannedOfferCodes(iosApp.subscriptionGroups ?? null);

  if (plannedOfferCodes.length == 0) {
    return null;
  }

  const client = await storeAccess.getAppleClient();
  const appleApp = await findApp(client, iosApp.bundleId);
  const liveSubscriptionIds = await listLiveSubscriptionIds(client, appleApp.id);
  const liveOfferCodesBySubscription = new Map<string, Promise<Map<string, LiveOfferCode>>>();

  // Offer codes of one subscription share one list request.
  function getLiveOfferCodes(
    subscriptionId: string,
    basePrice: ApplePrice,
  ): Promise<Map<string, LiveOfferCode>> {
    const listedOfferCodes = liveOfferCodesBySubscription.get(subscriptionId);

    if (listedOfferCodes != null) {
      return listedOfferCodes;
    }

    const listingOfferCodes = listLiveOfferCodes(client, subscriptionId, basePrice);
    liveOfferCodesBySubscription.set(subscriptionId, listingOfferCodes);

    return listingOfferCodes;
  }

  const offerCodeUpserts = await Promise.all(
    plannedOfferCodes.map(async function findOfferCodeUpsert(plannedOfferCode) {
      const subscriptionId = liveSubscriptionIds.get(plannedOfferCode.productId) ?? null;

      if (subscriptionId == null) {
        return listOfferCodeChanges({
          plannedOfferCode,
          liveOfferCode: null,
          liveCustomCodes: [],
          offerPrices: null,
        });
      }

      const liveOfferCodes = await getLiveOfferCodes(subscriptionId, plannedOfferCode.basePrice);
      const liveOfferCode = liveOfferCodes.get(plannedOfferCode.offerName) ?? null;

      if (liveOfferCode == null) {
        const offerPrices = await listOfferPrices(client, subscriptionId, plannedOfferCode);

        return listOfferCodeChanges({
          plannedOfferCode,
          liveOfferCode: null,
          liveCustomCodes: [],
          offerPrices,
        });
      }

      const liveCustomCodes = await listLiveCustomCodes(client, liveOfferCode.id);

      return listOfferCodeChanges({
        plannedOfferCode,
        liveOfferCode,
        liveCustomCodes,
        offerPrices: null,
      });
    }),
  );
  const changedOfferCodes = offerCodeUpserts.filter(function isChangedOfferCode(offerCodeUpsert) {
    return offerCodeUpsert.changes.length > 0;
  });
  const changes = changedOfferCodes.flatMap(function pickChanges(offerCodeUpsert) {
    return offerCodeUpsert.changes;
  });

  async function applyChanges(): Promise<void> {
    let subscriptionIds = liveSubscriptionIds;
    const hasNewSubscription = changedOfferCodes.some(
      function isOfNewSubscription(offerCodeUpsert) {
        return !subscriptionIds.has(offerCodeUpsert.plannedOfferCode.productId);
      },
    );

    // The subscriptions surface runs first and creates the missing subscriptions.
    if (hasNewSubscription) {
      subscriptionIds = await listLiveSubscriptionIds(client, appleApp.id);
    }

    for (const offerCodeUpsert of changedOfferCodes) {
      // biome-ignore lint/performance/noAwaitInLoops: one offer code at a time, so a failure stops at a known offer code.
      await saveOfferCode(client, subscriptionIds, offerCodeUpsert);
    }
  }

  return {
    surface: appleOfferCodesSurface.name,
    store: appleOfferCodesSurface.store,
    changes,
    manualBlockers: [],
    applyChanges,
  };
}

function listPlannedOfferCodes(
  subscriptionGroups: AppleSubscriptionGroups | null,
): PlannedOfferCode[] {
  const plannedOfferCodes: PlannedOfferCode[] = [];

  for (const [groupName, subscriptionGroup] of Object.entries(subscriptionGroups ?? {})) {
    for (const [productId, subscription] of Object.entries(subscriptionGroup.subscriptions)) {
      for (const [offerName, offerCode] of Object.entries(subscription.offerCodes ?? {})) {
        plannedOfferCodes.push({
          productId,
          offerName,
          label: `ios.subscriptionGroups.${groupName}.subscriptions.${productId}.offerCodes.${offerName}`,
          basePrice: subscription.price,
          offerCode,
        });
      }
    }
  }

  return plannedOfferCodes;
}
