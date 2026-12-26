import {
  findIncludedCustomerPrice,
  listDocumentResources,
  pickAttribute,
  pickListedAttribute,
  pickResources,
} from '#src/apple/documents';
import type { AppleRequestClient } from '#src/apple/client';
import { pickFields } from '#src/unknown-fields';
import type { AppleSubscription, IntroductoryOffer } from '#src/apple/subscriptions/settings';

/** The group, subscription, localization, price and offer list endpoints allow at most 200 per page. */
const LIST_PAGE_SIZE = 200;

export interface LiveLocalization {
  id: string;
  name: string | null;
  description: string | null;
}

interface LiveSubscriptionSummary {
  id: string;
  referenceName: string | null;
  period: string | null;
}

/** The terms of an introductory offer or offer code as App Store Connect has them. */
export interface OfferTerms {
  mode: string | null;
  duration: string | null;
  periods: number | null;
  amount: string | null;
}

/** A subscription App Store Connect already has. livePrice is null when it has no price yet. */
export interface LiveSubscription {
  summary: LiveSubscriptionSummary;
  localizationsByLocale: Map<string, LiveLocalization>;
  livePrice: string | null;
  liveOffer: OfferTerms | null;
}

/** A group App Store Connect already has, with the subscriptions it holds. */
export interface LiveGroup {
  id: string;
  localizationsByLocale: Map<string, LiveLocalization>;
  subscriptionsByProductId: Map<string, LiveSubscriptionSummary>;
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-subscriptiongroups */
export async function listLiveGroupIds(
  client: AppleRequestClient,
  appId: string,
): Promise<Map<string, string>> {
  const groupsDocument = await client.request(
    'GET',
    `/apps/${appId}/subscriptionGroups?fields[subscriptionGroups]=referenceName&limit=${LIST_PAGE_SIZE}`,
  );
  const liveGroupIdsByName = new Map<string, string>();

  for (const liveGroup of pickResources(groupsDocument)) {
    const referenceName = pickAttribute(liveGroup, 'referenceName');

    if (referenceName != null) {
      liveGroupIdsByName.set(referenceName, liveGroup.id);
    }
  }

  return liveGroupIdsByName;
}

/**
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-subscriptiongroups-_id_-subscriptiongrouplocalizations
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-subscriptiongroups-_id_-subscriptions
 */
export async function getLiveGroup(
  client: AppleRequestClient,
  groupId: string | undefined,
): Promise<LiveGroup | null> {
  if (groupId == null) {
    return null;
  }

  const [localizationsByLocale, subscriptionsDocument] = await Promise.all([
    listLiveLocalizations(
      client,
      `/subscriptionGroups/${groupId}/subscriptionGroupLocalizations?fields[subscriptionGroupLocalizations]=name,locale&limit=${LIST_PAGE_SIZE}`,
    ),
    client.request(
      'GET',
      `/subscriptionGroups/${groupId}/subscriptions?fields[subscriptions]=name,productId,subscriptionPeriod&limit=${LIST_PAGE_SIZE}`,
    ),
  ]);
  const subscriptionsByProductId = new Map<string, LiveSubscriptionSummary>();

  for (const liveSubscription of pickResources(subscriptionsDocument)) {
    const productId = pickAttribute(liveSubscription, 'productId');

    if (productId != null) {
      subscriptionsByProductId.set(productId, {
        id: liveSubscription.id,
        referenceName: pickAttribute(liveSubscription, 'name'),
        period: pickAttribute(liveSubscription, 'subscriptionPeriod'),
      });
    }
  }

  return { id: groupId, localizationsByLocale, subscriptionsByProductId };
}

/** Group and subscription localizations share one shape; description is null for a group. */
async function listLiveLocalizations(
  client: AppleRequestClient,
  localizationsPath: string,
): Promise<Map<string, LiveLocalization>> {
  const localizationsDocument = await client.request('GET', localizationsPath);
  const localizationsByLocale = new Map<string, LiveLocalization>();

  for (const liveLocalization of pickResources(localizationsDocument)) {
    const locale = pickAttribute(liveLocalization, 'locale');

    if (locale != null) {
      localizationsByLocale.set(locale, {
        id: liveLocalization.id,
        name: pickAttribute(liveLocalization, 'name'),
        description: pickAttribute(liveLocalization, 'description'),
      });
    }
  }

  return localizationsByLocale;
}

export async function getLiveSubscription(
  client: AppleRequestClient,
  summary: LiveSubscriptionSummary | undefined,
  plannedSubscription: AppleSubscription,
): Promise<LiveSubscription | null> {
  if (summary == null) {
    return null;
  }

  const territory = plannedSubscription.price.territory;
  const [localizationsByLocale, livePrice, liveOffer] = await Promise.all([
    listLiveLocalizations(
      client,
      `/subscriptions/${summary.id}/subscriptionLocalizations?fields[subscriptionLocalizations]=name,locale,description&limit=${LIST_PAGE_SIZE}`,
    ),
    getLivePrice(client, summary.id, territory),
    getLiveOffer({
      client,
      subscriptionId: summary.id,
      territory,
      plannedOffer: plannedSubscription.introductoryOffer,
    }),
  ]);

  return { summary, localizationsByLocale, livePrice, liveOffer };
}

/**
 * The customer price in force today in the territory, or null when the subscription has none.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-subscriptions-_id_-prices
 */
async function getLivePrice(
  client: AppleRequestClient,
  subscriptionId: string,
  territory: string,
): Promise<string | null> {
  const pricesDocument = await client.request(
    'GET',
    `/subscriptions/${subscriptionId}/prices?filter[territory]=${encodeURIComponent(territory)}&include=subscriptionPricePoint&fields[subscriptionPrices]=startDate,subscriptionPricePoint&fields[subscriptionPricePoints]=customerPrice&limit=${LIST_PAGE_SIZE}`,
  );
  const today = new Date().toISOString().slice(0, 10);
  const startedPrices = listDocumentResources(pricesDocument).filter(
    function hasStarted(priceFields) {
      const startDate = pickListedAttribute(priceFields, 'startDate');

      return startDate == null || startDate <= today;
    },
  );

  // A price without a start date is the first one, so the latest start is the one in force.
  startedPrices.sort(function compareStartDates(firstPrice, secondPrice) {
    const firstStart = pickListedAttribute(firstPrice, 'startDate');
    const secondStart = pickListedAttribute(secondPrice, 'startDate');
    const isFirstWithoutStart = firstStart == null;
    const isSecondWithoutStart = secondStart == null;

    if (isFirstWithoutStart) {
      return -1;
    }

    if (isSecondWithoutStart) {
      return 1;
    }

    return firstStart.localeCompare(secondStart);
  });

  const currentPrice = startedPrices.at(-1);

  if (currentPrice == null) {
    return null;
  }

  return findIncludedCustomerPrice({
    document: pricesDocument,
    priceResource: currentPrice,
    relationshipName: 'subscriptionPricePoint',
    pricePointType: 'subscriptionPricePoints',
  });
}

interface GetLiveOfferOptions {
  client: AppleRequestClient;
  subscriptionId: string;
  territory: string;
  plannedOffer: IntroductoryOffer | null;
}

/**
 * The introductory offer still running in the territory; read only when one is planned.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-subscriptions-_id_-introductoryoffers
 */
async function getLiveOffer({
  client,
  subscriptionId,
  territory,
  plannedOffer,
}: GetLiveOfferOptions): Promise<OfferTerms | null> {
  if (plannedOffer == null) {
    return null;
  }

  const offersDocument = await client.request(
    'GET',
    `/subscriptions/${subscriptionId}/introductoryOffers?filter[territory]=${encodeURIComponent(territory)}&include=subscriptionPricePoint&fields[subscriptionIntroductoryOffers]=offerMode,duration,numberOfPeriods,endDate,subscriptionPricePoint&fields[subscriptionPricePoints]=customerPrice&limit=${LIST_PAGE_SIZE}`,
  );
  const today = new Date().toISOString().slice(0, 10);
  const runningOffer = listDocumentResources(offersDocument).find(function isRunning(offerFields) {
    const endDate = pickListedAttribute(offerFields, 'endDate');

    return endDate == null || endDate > today;
  });

  if (runningOffer == null) {
    return null;
  }

  return {
    mode: pickListedAttribute(runningOffer, 'offerMode'),
    duration: pickListedAttribute(runningOffer, 'duration'),
    periods: pickPeriodCount(runningOffer),
    amount: findIncludedCustomerPrice({
      document: offersDocument,
      priceResource: runningOffer,
      relationshipName: 'subscriptionPricePoint',
      pricePointType: 'subscriptionPricePoints',
    }),
  };
}

function pickPeriodCount(offerFields: Record<string, unknown>): number | null {
  const attributes = pickFields(offerFields['attributes']);

  if (attributes == null) {
    return null;
  }

  const periods = attributes['numberOfPeriods'];

  if (typeof periods != 'number') {
    return null;
  }

  return periods;
}
