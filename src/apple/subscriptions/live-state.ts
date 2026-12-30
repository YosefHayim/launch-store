import {
  type AppleResource,
  findIncludedCustomerPrice,
  listDocumentResources,
  mapByAttribute,
  pickAttribute,
  pickListedAttribute,
  pickRelationshipId,
} from '#src/apple/documents';
import {
  type AppleRequestClient,
  listAllApplePages,
  listAllAppleResources,
} from '#src/apple/client';
import { getTodayDate, priceRules } from '#src/apple/price-rules';
import { pickFields } from '#src/unknown-fields';
import type { AppleSubscription, IntroductoryOffer } from '#src/apple/subscriptions/settings';

/** The group, subscription, localization, price and offer list endpoints allow at most 200 per page. */
const LIST_PAGE_SIZE = 200;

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
  localizationsByLocale: Map<string, AppleResource>;
  livePrice: string | null;
  liveOffer: OfferTerms | null;
}

/** A group App Store Connect already has, with the subscriptions it holds. */
export interface LiveGroup {
  id: string;
  localizationsByLocale: Map<string, AppleResource>;
  subscriptionsByProductId: Map<string, LiveSubscriptionSummary>;
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-subscriptiongroups */
export async function listLiveGroupIds(
  client: AppleRequestClient,
  appId: string,
): Promise<Map<string, string>> {
  const liveGroups = await listAllAppleResources(
    client,
    `/apps/${appId}/subscriptionGroups?fields[subscriptionGroups]=referenceName&limit=${LIST_PAGE_SIZE}`,
  );
  const liveGroupIdsByName = new Map<string, string>();

  for (const liveGroup of liveGroups) {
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

  const [localizationsByLocale, liveSubscriptions] = await Promise.all([
    listLiveLocalizations(
      client,
      `/subscriptionGroups/${groupId}/subscriptionGroupLocalizations?fields[subscriptionGroupLocalizations]=name,locale&limit=${LIST_PAGE_SIZE}`,
    ),
    listAllAppleResources(
      client,
      `/subscriptionGroups/${groupId}/subscriptions?fields[subscriptions]=name,productId,subscriptionPeriod&limit=${LIST_PAGE_SIZE}`,
    ),
  ]);
  const subscriptionsByProductId = new Map<string, LiveSubscriptionSummary>();

  for (const liveSubscription of liveSubscriptions) {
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

/** The localizations of a group or a subscription, keyed by locale. */
async function listLiveLocalizations(
  client: AppleRequestClient,
  localizationsPath: string,
): Promise<Map<string, AppleResource>> {
  const liveLocalizations = await listAllAppleResources(client, localizationsPath);

  return mapByAttribute(liveLocalizations, 'locale');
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
  const pricesPages = await listAllApplePages(
    client,
    `/subscriptions/${subscriptionId}/prices?filter[territory]=${encodeURIComponent(territory)}&include=subscriptionPricePoint&fields[subscriptionPrices]=startDate,subscriptionPricePoint&fields[subscriptionPricePoints]=customerPrice&limit=${LIST_PAGE_SIZE}`,
  );
  const today = getTodayDate();
  const startedPrices: { startDate: string | null; customerPrice: string | null }[] = [];

  for (const pricesPage of pricesPages) {
    for (const priceFields of listDocumentResources(pricesPage)) {
      if (priceRules.isInForce(priceFields, today)) {
        const startDate = pickListedAttribute(priceFields, 'startDate');
        const customerPrice = findIncludedCustomerPrice({
          document: pricesPage,
          priceResource: priceFields,
          relationshipName: 'subscriptionPricePoint',
          pricePointType: 'subscriptionPricePoints',
        });

        startedPrices.push({ startDate, customerPrice });
      }
    }
  }

  // Apple sends no end date here, and a price without a start date is the first one, so the
  // latest start is the one in force.
  startedPrices.sort(function compareStartDates(firstPrice, secondPrice) {
    if (firstPrice.startDate == null) {
      return -1;
    }

    if (secondPrice.startDate == null) {
      return 1;
    }

    return firstPrice.startDate.localeCompare(secondPrice.startDate);
  });

  return startedPrices.at(-1)?.customerPrice ?? null;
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

  const offersPages = await listAllApplePages(
    client,
    `/subscriptions/${subscriptionId}/introductoryOffers?filter[territory]=${encodeURIComponent(territory)}&include=subscriptionPricePoint&fields[subscriptionIntroductoryOffers]=offerMode,duration,numberOfPeriods,endDate,subscriptionPricePoint&fields[subscriptionPricePoints]=customerPrice&limit=${LIST_PAGE_SIZE}`,
  );

  for (const offersPage of offersPages) {
    const runningOffer = listDocumentResources(offersPage).find(isRunningOffer);

    if (runningOffer != null) {
      return {
        mode: pickListedAttribute(runningOffer, 'offerMode'),
        duration: pickListedAttribute(runningOffer, 'duration'),
        periods: pickPeriodCount(runningOffer),
        amount: findIncludedCustomerPrice({
          document: offersPage,
          priceResource: runningOffer,
          relationshipName: 'subscriptionPricePoint',
          pricePointType: 'subscriptionPricePoints',
        }),
      };
    }
  }

  return null;
}

function isRunningOffer(offerFields: Record<string, unknown>): boolean {
  return !priceRules.hasEnded(offerFields, getTodayDate());
}

/** An introductory offer that has not ended, in the one territory it is for. */
export interface RunningOffer {
  territory: string | null;
  mode: string | null;
  duration: string | null;
  periods: number | null;
  pricePointId: string | null;
}

/**
 * The introductory offers still running, in every territory.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-subscriptions-_id_-introductoryoffers
 */
export async function listRunningOffers(
  client: AppleRequestClient,
  subscriptionId: string,
): Promise<RunningOffer[]> {
  // Relationship ids appear only for relationships named in the include parameter.
  const offersPages = await listAllApplePages(
    client,
    `/subscriptions/${subscriptionId}/introductoryOffers?include=territory,subscriptionPricePoint&fields[subscriptionIntroductoryOffers]=offerMode,duration,numberOfPeriods,endDate,territory,subscriptionPricePoint&limit=${LIST_PAGE_SIZE}`,
  );
  const runningOffers = offersPages.flatMap(listDocumentResources).filter(isRunningOffer);

  return runningOffers.map(function createRunningOffer(offerFields) {
    return {
      territory: pickRelationshipId(offerFields, 'territory'),
      mode: pickListedAttribute(offerFields, 'offerMode'),
      duration: pickListedAttribute(offerFields, 'duration'),
      periods: pickPeriodCount(offerFields),
      pricePointId: pickRelationshipId(offerFields, 'subscriptionPricePoint'),
    };
  });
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
