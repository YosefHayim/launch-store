// App Store subscriptions that launch keeps in line with launch.config.ts: per group
// reference name, the group's display names and its subscriptions, each with a
// period, localizations, one base price, and an optional introductory offer. Launch
// creates what is missing and updates names and prices. It never deletes anything,
// and it never edits an introductory offer, because Apple does not allow that. Offer
// codes are read here with their subscription and synced by offer-codes.ts.

import { findApp } from '#src/apple/apps';
import type { LaunchSettings } from '#src/settings/launch-settings';
import type { StoreAccess, StoreSurface, SurfacePlan } from '#src/store-sync/store-surface';
import { listLiveGroupIds, getLiveGroup } from '#src/apple/subscriptions/live-state';
import { listGroupChanges } from '#src/apple/subscriptions/changes';
import { saveSubscriptionGroup } from '#src/apple/subscriptions/save';

export const appleSubscriptionsSurface: StoreSurface = {
  name: 'subscriptions',
  store: 'apple',
  planChanges: planAppleSubscriptions,
};

async function planAppleSubscriptions(
  settings: LaunchSettings,
  storeAccess: StoreAccess,
): Promise<SurfacePlan | null> {
  const iosApp = settings.ios;

  if (iosApp == null) {
    return null;
  }

  const plannedGroups = iosApp.subscriptionGroups;

  if (plannedGroups == null) {
    return null;
  }

  const client = await storeAccess.getAppleClient();
  const appleApp = await findApp(client, iosApp.bundleId);
  const liveGroupIdsByName = await listLiveGroupIds(client, appleApp.id);
  const groupUpserts = await Promise.all(
    Object.entries(plannedGroups).map(async function findGroupUpsert([groupName, plannedGroup]) {
      const liveGroup = await getLiveGroup(client, liveGroupIdsByName.get(groupName));

      return listGroupChanges({ client, groupName, liveGroup, plannedGroup });
    }),
  );
  const changedGroups = groupUpserts.filter(function isChangedGroup(groupUpsert) {
    return groupUpsert.changes.length > 0;
  });
  const changes = changedGroups.flatMap(function pickChanges(groupUpsert) {
    return groupUpsert.changes;
  });

  async function applyChanges(): Promise<void> {
    for (const groupUpsert of changedGroups) {
      // biome-ignore lint/performance/noAwaitInLoops: one group at a time, so a failure stops at a known group.
      await saveSubscriptionGroup(client, appleApp.id, groupUpsert);
    }
  }

  return {
    surface: appleSubscriptionsSurface.name,
    store: appleSubscriptionsSurface.store,
    changes,
    manualBlockers: [],
    applyChanges,
  };
}
