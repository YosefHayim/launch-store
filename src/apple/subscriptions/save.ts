import { pickAttribute, pickCreatedResource } from '#src/apple/connection/documents';
import type { AppleRequestClient } from '#src/apple/connection/client';
import { saveAppleLocalization } from '#src/apple/connection/localizations';
import type { EqualPricePoint } from '#src/apple/subscription-pricing';
import {
  type GroupUpsert,
  type SubscriptionUpsert,
  hasFieldChange,
} from '#src/apple/subscriptions/changes';
import { listChangedEqualPrices, listNewOfferPrices } from '#src/apple/subscriptions/prices';
import type { IntroductoryOffer } from '#src/apple/subscriptions/settings';

/** @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-subscriptiongrouplocalizations */
export async function saveSubscriptionGroup(
  client: AppleRequestClient,
  appId: string,
  groupUpsert: GroupUpsert,
): Promise<void> {
  const groupId = await getGroupIdToEdit(client, appId, groupUpsert);

  for (const [locale, plannedLocalization] of Object.entries(
    groupUpsert.plannedGroup.localizations,
  )) {
    const liveLocalization = groupUpsert.liveGroup?.localizationsByLocale.get(locale) ?? null;

    if (pickAttribute(liveLocalization, 'name') != plannedLocalization.name) {
      // biome-ignore lint/performance/noAwaitInLoops: one locale at a time, so a failure stops at a known locale.
      await saveAppleLocalization(client, {
        type: 'subscriptionGroupLocalizations',
        locale,
        liveLocalization,
        attributes: { name: plannedLocalization.name },
        parent: { relationshipName: 'subscriptionGroup', type: 'subscriptionGroups', id: groupId },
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
  client: AppleRequestClient,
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

/** @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-subscriptionlocalizations */
async function saveSubscription(
  client: AppleRequestClient,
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
    const isNameChanged = pickAttribute(liveLocalization, 'name') != plannedLocalization.name;
    const isDescriptionChanged =
      pickAttribute(liveLocalization, 'description') != plannedLocalization.description;
    const isLocalizationChanged = isNameChanged || isDescriptionChanged;

    if (isLocalizationChanged) {
      // biome-ignore lint/performance/noAwaitInLoops: one locale at a time, so a failure stops at a known locale.
      await saveAppleLocalization(client, {
        type: 'subscriptionLocalizations',
        locale,
        liveLocalization,
        attributes: {
          name: plannedLocalization.name,
          description: plannedLocalization.description,
        },
        parent: { relationshipName: 'subscription', type: 'subscriptions', id: subscriptionId },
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
  client: AppleRequestClient,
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

interface SetTerritoryPriceOptions {
  client: AppleRequestClient;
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
  client: AppleRequestClient;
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
