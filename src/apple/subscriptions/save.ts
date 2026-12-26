import { pickCreatedResource } from '#src/apple/documents';
import type { AppleReleaseClient } from '#src/apple/client';
import {
  type GroupUpsert,
  type SubscriptionUpsert,
  hasFieldChange,
} from '#src/apple/subscriptions/changes';
import {
  listChangedEqualPrices,
  listNewOfferPrices,
  type EqualPricePoint,
} from '#src/apple/subscriptions/prices';
import type { LiveLocalization } from '#src/apple/subscriptions/live-state';
import type { IntroductoryOffer } from '#src/apple/subscriptions/settings';

export async function saveSubscriptionGroup(
  client: AppleReleaseClient,
  appId: string,
  groupUpsert: GroupUpsert,
): Promise<void> {
  const groupId = await getGroupIdToEdit(client, appId, groupUpsert);

  for (const [locale, plannedLocalization] of Object.entries(
    groupUpsert.plannedGroup.localizations,
  )) {
    const liveLocalization = groupUpsert.liveGroup?.localizationsByLocale.get(locale) ?? null;

    if (liveLocalization?.name != plannedLocalization.name) {
      // biome-ignore lint/performance/noAwaitInLoops: one locale at a time, so a failure stops at a known locale.
      await saveLocalization(client, {
        resourceType: 'subscriptionGroupLocalizations',
        parentLink: { subscriptionGroup: { data: { type: 'subscriptionGroups', id: groupId } } },
        locale,
        liveLocalization,
        plannedAttributes: { name: plannedLocalization.name },
      });
    }
  }

  const changedSubscriptions = groupUpsert.subscriptionUpserts.filter(
    function isChangedSubscription(subscriptionUpsert) {
      return subscriptionUpsert.changes.length > 0;
    },
  );

  for (const subscriptionUpsert of changedSubscriptions) {
    // biome-ignore lint/performance/noAwaitInLoops: one subscription at a time, so a failure stops at a known subscription.
    await saveSubscription(client, groupId, subscriptionUpsert);
  }
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-subscriptiongroups */
async function getGroupIdToEdit(
  client: AppleReleaseClient,
  appId: string,
  groupUpsert: GroupUpsert,
): Promise<string> {
  const liveGroup = groupUpsert.liveGroup;

  if (liveGroup != null) {
    return liveGroup.id;
  }

  const groupDocument = await client.request('POST', '/subscriptionGroups', {
    data: {
      type: 'subscriptionGroups',
      attributes: { referenceName: groupUpsert.groupName },
      relationships: { app: { data: { type: 'apps', id: appId } } },
    },
  });

  return pickCreatedResource(groupDocument).id;
}

async function saveSubscription(
  client: AppleReleaseClient,
  groupId: string,
  subscriptionUpsert: SubscriptionUpsert,
): Promise<void> {
  const { liveSubscription, plannedSubscription } = subscriptionUpsert;
  const subscriptionId = await getSubscriptionIdToEdit(client, groupId, subscriptionUpsert);
  // Finds the price points before other writes, so a price Apple does not offer stops early.
  const equalPrices = await listChangedEqualPrices(client, subscriptionId, subscriptionUpsert);
  const equalOfferPrices = await listNewOfferPrices(client, subscriptionId, subscriptionUpsert);

  const isExistingSubscription = liveSubscription != null;
  const isRenamed = hasFieldChange(subscriptionUpsert, 'referenceName');
  const isPeriodChanged = hasFieldChange(subscriptionUpsert, 'period');
  const isSubscriptionEdited = isExistingSubscription && (isRenamed || isPeriodChanged);

  if (isSubscriptionEdited) {
    await client.request('PATCH', `/subscriptions/${subscriptionId}`, {
      data: {
        type: 'subscriptions',
        id: subscriptionId,
        attributes: {
          name: plannedSubscription.referenceName,
          subscriptionPeriod: plannedSubscription.period,
        },
      },
    });
  }

  for (const [locale, plannedLocalization] of Object.entries(plannedSubscription.localizations)) {
    const liveLocalization = liveSubscription?.localizationsByLocale.get(locale) ?? null;
    const isNameChanged = liveLocalization?.name != plannedLocalization.name;
    const isDescriptionChanged = liveLocalization?.description != plannedLocalization.description;
    const isLocalizationChanged = isNameChanged || isDescriptionChanged;

    if (isLocalizationChanged) {
      // biome-ignore lint/performance/noAwaitInLoops: one locale at a time, so a failure stops at a known locale.
      await saveLocalization(client, {
        resourceType: 'subscriptionLocalizations',
        parentLink: { subscription: { data: { type: 'subscriptions', id: subscriptionId } } },
        locale,
        liveLocalization,
        plannedAttributes: {
          name: plannedLocalization.name,
          description: plannedLocalization.description,
        },
      });
    }
  }

  const hasLivePrice = liveSubscription?.livePrice != null;

  for (const equalPrice of equalPrices) {
    // biome-ignore lint/performance/noAwaitInLoops: one territory at a time, so a failure stops at a known territory.
    await setTerritoryPrice({ client, subscriptionId, equalPrice, hasLivePrice });
  }

  const plannedOffer = plannedSubscription.introductoryOffer;

  if (plannedOffer != null) {
    for (const equalOfferPrice of equalOfferPrices) {
      // biome-ignore lint/performance/noAwaitInLoops: one territory at a time, so a failure stops at a known territory.
      await createTerritoryOffer({ client, subscriptionId, plannedOffer, equalOfferPrice });
    }
  }
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-subscriptions */
async function getSubscriptionIdToEdit(
  client: AppleReleaseClient,
  groupId: string,
  subscriptionUpsert: SubscriptionUpsert,
): Promise<string> {
  const liveSubscription = subscriptionUpsert.liveSubscription;

  if (liveSubscription != null) {
    return liveSubscription.summary.id;
  }

  const subscriptionDocument = await client.request('POST', '/subscriptions', {
    data: {
      type: 'subscriptions',
      attributes: {
        name: subscriptionUpsert.plannedSubscription.referenceName,
        productId: subscriptionUpsert.productId,
        subscriptionPeriod: subscriptionUpsert.plannedSubscription.period,
      },
      relationships: { group: { data: { type: 'subscriptionGroups', id: groupId } } },
    },
  });

  return pickCreatedResource(subscriptionDocument).id;
}

interface PlannedLocalization {
  resourceType: 'subscriptionGroupLocalizations' | 'subscriptionLocalizations';
  parentLink: Record<string, unknown>;
  locale: string;
  liveLocalization: LiveLocalization | null;
  plannedAttributes: Record<string, string>;
}

/**
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-subscriptiongrouplocalizations
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-subscriptionlocalizations
 */
async function saveLocalization(
  client: AppleReleaseClient,
  plannedLocalization: PlannedLocalization,
): Promise<void> {
  const { resourceType, liveLocalization, plannedAttributes } = plannedLocalization;

  if (liveLocalization == null) {
    await client.request('POST', `/${resourceType}`, {
      data: {
        type: resourceType,
        attributes: { locale: plannedLocalization.locale, ...plannedAttributes },
        relationships: plannedLocalization.parentLink,
      },
    });

    return;
  }

  await client.request('PATCH', `/${resourceType}/${liveLocalization.id}`, {
    data: { type: resourceType, id: liveLocalization.id, attributes: plannedAttributes },
  });
}

interface SetTerritoryPriceOptions {
  client: AppleReleaseClient;
  subscriptionId: string;
  equalPrice: EqualPricePoint;
  hasLivePrice: boolean;
}

/**
 * Sets the price from today; current subscribers keep their price when one already exists.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-subscriptionprices
 */
async function setTerritoryPrice({
  client,
  subscriptionId,
  equalPrice,
  hasLivePrice,
}: SetTerritoryPriceOptions): Promise<void> {
  await client.request('POST', '/subscriptionPrices', {
    data: {
      type: 'subscriptionPrices',
      attributes: { startDate: null, preserveCurrentPrice: hasLivePrice },
      relationships: {
        subscription: { data: { type: 'subscriptions', id: subscriptionId } },
        territory: { data: { type: 'territories', id: equalPrice.territory } },
        subscriptionPricePoint: {
          data: { type: 'subscriptionPricePoints', id: equalPrice.pricePointId },
        },
      },
    },
  });
}

interface CreateTerritoryOfferOptions {
  client: AppleReleaseClient;
  subscriptionId: string;
  plannedOffer: IntroductoryOffer;
  equalOfferPrice: EqualPricePoint;
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-subscriptionintroductoryoffers */
async function createTerritoryOffer({
  client,
  subscriptionId,
  plannedOffer,
  equalOfferPrice,
}: CreateTerritoryOfferOptions): Promise<void> {
  const relationships: Record<string, unknown> = {
    subscription: { data: { type: 'subscriptions', id: subscriptionId } },
    territory: { data: { type: 'territories', id: equalOfferPrice.territory } },
  };

  if (plannedOffer.mode != 'FREE_TRIAL') {
    relationships['subscriptionPricePoint'] = {
      data: { type: 'subscriptionPricePoints', id: equalOfferPrice.pricePointId },
    };
  }

  await client.request('POST', '/subscriptionIntroductoryOffers', {
    data: {
      type: 'subscriptionIntroductoryOffers',
      attributes: {
        duration: plannedOffer.duration,
        offerMode: plannedOffer.mode,
        numberOfPeriods: plannedOffer.periods,
      },
      relationships,
    },
  });
}
