// App Store subscriptions that launch keeps in line with launch.config.ts: per group
// reference name, the group's display names and its subscriptions, each with a
// period, localizations, one base price, and an optional introductory offer. Launch
// creates what is missing and updates names and prices. It never deletes anything,
// and it never edits an introductory offer, because Apple does not allow that. Offer
// codes are read here with their subscription and synced by offer-codes.ts.

import {
  findIncludedCustomerPrice,
  listDocumentResources,
  pickAttribute,
  pickCreatedResource,
  pickListedAttribute,
  pickRelationshipId,
  pickResources,
  type AppleDocument,
  type AppleReleaseClient,
} from '#src/apple/client';
import { parseApplePrice, type ApplePrice } from '#src/apple/prices';
import type { LaunchSettings } from '#src/settings/launch-settings';
import type {
  StoreAccess,
  StoreChange,
  StoreSurface,
  SurfacePlan,
} from '#src/store-sync/store-surface';
import {
  isPriceAmount,
  pickFields,
  requireChoice,
  requireFields,
  requireKnownFields,
  requireString,
  requireStringFields,
} from '#src/unknown-fields';

const SUBSCRIPTION_GROUPS_LABEL = 'ios.subscriptionGroups';
const GROUP_FIELDS = ['localizations', 'subscriptions'] as const;
const GROUP_LOCALIZATION_FIELDS = ['name'] as const;
const SUBSCRIPTION_FIELDS = [
  'referenceName',
  'period',
  'localizations',
  'price',
  'introductoryOffer',
  'offerCodes',
] as const;
const LOCALIZATION_FIELDS = ['name', 'description'] as const;
const OFFER_FIELDS = ['mode', 'duration', 'periods', 'amount'] as const;
const OFFER_CODE_FIELDS = [
  'customerEligibilities',
  'offerEligibility',
  'mode',
  'duration',
  'periods',
  'amount',
  'customCodes',
] as const;
const CUSTOM_CODE_FIELDS = ['count', 'expires'] as const;

/** @see https://developer.apple.com/documentation/appstoreconnectapi/subscriptioncustomereligibility */
const CUSTOMER_ELIGIBILITIES = ['NEW', 'EXISTING', 'EXPIRED'] as const;

/** @see https://developer.apple.com/documentation/appstoreconnectapi/subscriptionoffereligibility */
const OFFER_CODE_ELIGIBILITIES = ['STACK_WITH_INTRO_OFFERS', 'REPLACE_INTRO_OFFERS'] as const;

/** @see https://developer.apple.com/documentation/appstoreconnectapi/subscription/attributes-data.dictionary */
const SUBSCRIPTION_PERIODS = [
  'ONE_WEEK',
  'ONE_MONTH',
  'TWO_MONTHS',
  'THREE_MONTHS',
  'SIX_MONTHS',
  'ONE_YEAR',
] as const;

/** @see https://developer.apple.com/documentation/appstoreconnectapi/subscriptionoffermode */
const OFFER_MODES = ['PAY_AS_YOU_GO', 'PAY_UP_FRONT', 'FREE_TRIAL'] as const;

/** @see https://developer.apple.com/documentation/appstoreconnectapi/subscriptionofferduration */
const OFFER_DURATIONS = [
  'THREE_DAYS',
  'ONE_WEEK',
  'TWO_WEEKS',
  'ONE_MONTH',
  'TWO_MONTHS',
  'THREE_MONTHS',
  'SIX_MONTHS',
  'ONE_YEAR',
] as const;

/** The group, subscription, localization, price and offer list endpoints allow at most 200 per page. */
const LIST_PAGE_SIZE = 200;

/** The price point and equalization lists allow at most 8000 per page, enough for every territory. */
const PRICE_POINTS_PAGE_SIZE = 8000;

export type SubscriptionPeriod = (typeof SUBSCRIPTION_PERIODS)[number];
export type IntroductoryOfferMode = (typeof OFFER_MODES)[number];
export type IntroductoryOfferDuration = (typeof OFFER_DURATIONS)[number];
export type OfferCodeCustomerEligibility = (typeof CUSTOMER_ELIGIBILITIES)[number];
export type OfferCodeEligibility = (typeof OFFER_CODE_ELIGIBILITIES)[number];

/** The group name buyers see in one locale. */
export interface SubscriptionGroupLocalization {
  name: string;
}

/** The name and description buyers see in one locale. */
export interface SubscriptionLocalization {
  name: string;
  description: string;
}

/** A first-time offer; amount is the price per period, and a free trial has none. */
export interface IntroductoryOffer {
  mode: IntroductoryOfferMode;
  duration: IntroductoryOfferDuration;
  periods: number;
  amount: string | null;
}

/** A code buyers type to redeem an offer; expires is a YYYY-MM-DD date, or null for no end. */
export interface CustomOfferCode {
  count: number;
  expires: string | null;
}

/**
 * An offer buyers redeem with a code: the terms of an introductory offer, who may redeem
 * it, and the custom codes that redeem it.
 */
export interface SubscriptionOfferCode extends IntroductoryOffer {
  customerEligibilities: OfferCodeCustomerEligibility[];
  offerEligibility: OfferCodeEligibility;
  customCodes: Record<string, CustomOfferCode> | null;
}

/** Offer codes per offer name. */
export type SubscriptionOfferCodes = Record<string, SubscriptionOfferCode>;

export interface AppleSubscription {
  referenceName: string;
  period: SubscriptionPeriod;
  localizations: Record<string, SubscriptionLocalization>;
  price: ApplePrice;
  introductoryOffer: IntroductoryOffer | null;
  offerCodes?: SubscriptionOfferCodes;
}

export interface AppleSubscriptionGroup {
  localizations: Record<string, SubscriptionGroupLocalization>;
  subscriptions: Record<string, AppleSubscription>;
}

/** Subscription groups per reference name. */
export type AppleSubscriptionGroups = Record<string, AppleSubscriptionGroup>;

interface LiveLocalization {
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
interface LiveSubscription {
  summary: LiveSubscriptionSummary;
  localizationsByLocale: Map<string, LiveLocalization>;
  livePrice: string | null;
  liveOffer: OfferTerms | null;
}

/** A group App Store Connect already has, with the subscriptions it holds. */
interface LiveGroup {
  id: string;
  localizationsByLocale: Map<string, LiveLocalization>;
  subscriptionsByProductId: Map<string, LiveSubscriptionSummary>;
}

/** What one subscription needs: liveSubscription is null when App Store Connect does not have it yet. */
interface SubscriptionUpsert {
  productId: string;
  label: string;
  liveSubscription: LiveSubscription | null;
  plannedSubscription: AppleSubscription;
  changes: StoreChange[];
}

/** What one group needs: changes hold the group's own changes and its subscriptions' changes. */
interface GroupUpsert {
  groupName: string;
  liveGroup: LiveGroup | null;
  plannedGroup: AppleSubscriptionGroup;
  changes: StoreChange[];
  subscriptionUpserts: SubscriptionUpsert[];
}

/** One territory's price point that equals the base price. */
export interface EqualPricePoint {
  territory: string;
  pricePointId: string;
}

export function parseAppleSubscriptionGroups(candidate: unknown): AppleSubscriptionGroups | null {
  const isMissing = candidate == null;

  if (isMissing) {
    return null;
  }

  const groupsByName = requireFields(candidate, SUBSCRIPTION_GROUPS_LABEL);
  const subscriptionGroups: AppleSubscriptionGroups = {};

  for (const [groupName, groupCandidate] of Object.entries(groupsByName)) {
    subscriptionGroups[groupName] = parseSubscriptionGroup(
      groupCandidate,
      `${SUBSCRIPTION_GROUPS_LABEL}.${groupName}`,
    );
  }

  return subscriptionGroups;
}

function parseSubscriptionGroup(candidate: unknown, label: string): AppleSubscriptionGroup {
  const groupFields = requireKnownFields(candidate, GROUP_FIELDS, label);
  const localizationsLabel = `${label}.localizations`;
  const localizationsByLocale = requireFields(groupFields['localizations'], localizationsLabel);
  const localizations: Record<string, SubscriptionGroupLocalization> = {};

  for (const [locale, localizationCandidate] of Object.entries(localizationsByLocale)) {
    const localizationLabel = `${localizationsLabel}.${locale}`;
    const localizationFields = requireStringFields(
      localizationCandidate,
      GROUP_LOCALIZATION_FIELDS,
      localizationLabel,
    );

    localizations[locale] = {
      name: requireString(localizationFields, 'name', `${localizationLabel}.name`),
    };
  }

  const subscriptionsLabel = `${label}.subscriptions`;
  const subscriptionsByProductId = requireFields(groupFields['subscriptions'], subscriptionsLabel);
  const subscriptions: Record<string, AppleSubscription> = {};

  for (const [productId, subscriptionCandidate] of Object.entries(subscriptionsByProductId)) {
    subscriptions[productId] = parseSubscription(
      subscriptionCandidate,
      `${subscriptionsLabel}.${productId}`,
    );
  }

  return { localizations, subscriptions };
}

function parseSubscription(candidate: unknown, label: string): AppleSubscription {
  const subscriptionFields = requireKnownFields(candidate, SUBSCRIPTION_FIELDS, label);
  const referenceName = requireString(
    subscriptionFields,
    'referenceName',
    `${label}.referenceName`,
  );
  const period = requireChoice(
    subscriptionFields['period'],
    SUBSCRIPTION_PERIODS,
    `${label}.period`,
  );
  const localizationsLabel = `${label}.localizations`;
  const localizationsByLocale = requireFields(
    subscriptionFields['localizations'],
    localizationsLabel,
  );
  const localizations: Record<string, SubscriptionLocalization> = {};

  for (const [locale, localizationCandidate] of Object.entries(localizationsByLocale)) {
    const localizationLabel = `${localizationsLabel}.${locale}`;
    const localizationFields = requireStringFields(
      localizationCandidate,
      LOCALIZATION_FIELDS,
      localizationLabel,
    );

    localizations[locale] = {
      name: requireString(localizationFields, 'name', `${localizationLabel}.name`),
      description: requireString(
        localizationFields,
        'description',
        `${localizationLabel}.description`,
      ),
    };
  }

  const price = parseApplePrice(subscriptionFields['price'], `${label}.price`);
  const introductoryOffer = parseIntroductoryOffer(
    subscriptionFields['introductoryOffer'],
    `${label}.introductoryOffer`,
  );
  const subscription: AppleSubscription = {
    referenceName,
    period,
    localizations,
    price,
    introductoryOffer,
  };
  const offerCodes = parseOfferCodes(subscriptionFields['offerCodes'], `${label}.offerCodes`);
  const hasOfferCodes = offerCodes != null;

  if (hasOfferCodes) {
    subscription.offerCodes = offerCodes;
  }

  return subscription;
}

function parseIntroductoryOffer(candidate: unknown, label: string): IntroductoryOffer | null {
  const isMissing = candidate == null;

  if (isMissing) {
    return null;
  }

  const offerFields = requireKnownFields(candidate, OFFER_FIELDS, label);

  return parseOfferTerms(offerFields, label);
}

/** The mode, duration, period count and amount that introductory offers and offer codes share. */
function parseOfferTerms(offerFields: Record<string, unknown>, label: string): IntroductoryOffer {
  const mode = requireChoice(offerFields['mode'], OFFER_MODES, `${label}.mode`);
  const duration = requireChoice(offerFields['duration'], OFFER_DURATIONS, `${label}.duration`);
  const periods = offerFields['periods'];
  const isWholePeriodCount = Number.isInteger(periods) && Number(periods) > 0;

  if (!isWholePeriodCount) {
    throw new Error(`${label}.periods must be a whole number above 0.`);
  }

  const isFreeTrial = mode == 'FREE_TRIAL';
  const hasAmount = offerFields['amount'] != null;

  if (isFreeTrial && hasAmount) {
    throw new Error(`${label}.amount is not allowed for a FREE_TRIAL.`);
  }

  let amount: string | null = null;

  if (!isFreeTrial) {
    amount = requirePriceAmount(offerFields, `${label}.amount`);
  }

  return { mode, duration, periods: Number(periods), amount };
}

function parseOfferCodes(candidate: unknown, label: string): SubscriptionOfferCodes | null {
  const isMissing = candidate == null;

  if (isMissing) {
    return null;
  }

  const offerCodesByName = requireFields(candidate, label);
  const offerCodes: SubscriptionOfferCodes = {};

  for (const [offerName, offerCodeCandidate] of Object.entries(offerCodesByName)) {
    const offerCodeLabel = `${label}.${offerName}`;
    const offerCodeFields = requireKnownFields(
      offerCodeCandidate,
      OFFER_CODE_FIELDS,
      offerCodeLabel,
    );
    const eligibilitiesLabel = `${offerCodeLabel}.customerEligibilities`;
    const eligibilityCandidates = offerCodeFields['customerEligibilities'];
    const hasEligibilities =
      Array.isArray(eligibilityCandidates) && eligibilityCandidates.length > 0;

    if (!hasEligibilities) {
      throw new Error(`${eligibilitiesLabel} must list NEW, EXISTING, or EXPIRED buyers.`);
    }

    const customerEligibilities = eligibilityCandidates.map(function requireCustomerEligibility(
      eligibilityCandidate: unknown,
    ) {
      return requireChoice(eligibilityCandidate, CUSTOMER_ELIGIBILITIES, eligibilitiesLabel);
    });
    const offerEligibility = requireChoice(
      offerCodeFields['offerEligibility'],
      OFFER_CODE_ELIGIBILITIES,
      `${offerCodeLabel}.offerEligibility`,
    );

    offerCodes[offerName] = {
      ...parseOfferTerms(offerCodeFields, offerCodeLabel),
      customerEligibilities,
      offerEligibility,
      customCodes: parseCustomOfferCodes(
        offerCodeFields['customCodes'],
        `${offerCodeLabel}.customCodes`,
      ),
    };
  }

  return offerCodes;
}

function parseCustomOfferCodes(
  candidate: unknown,
  label: string,
): Record<string, CustomOfferCode> | null {
  const isMissing = candidate == null;

  if (isMissing) {
    return null;
  }

  const customCodesByCode = requireFields(candidate, label);
  const customCodes: Record<string, CustomOfferCode> = {};

  for (const [customCode, customCodeCandidate] of Object.entries(customCodesByCode)) {
    const customCodeLabel = `${label}.${customCode}`;
    const customCodeFields = requireKnownFields(
      customCodeCandidate,
      CUSTOM_CODE_FIELDS,
      customCodeLabel,
    );
    const count = customCodeFields['count'];
    const isWholeCount = Number.isInteger(count) && Number(count) > 0;

    if (!isWholeCount) {
      throw new Error(`${customCodeLabel}.count must be a whole number above 0.`);
    }

    let expires: string | null = null;
    const hasExpires = customCodeFields['expires'] != null;

    if (hasExpires) {
      expires = requireString(customCodeFields, 'expires', `${customCodeLabel}.expires`);
    }

    // A calendar date such as 2027-01-31.
    const isCalendarDate = expires == null || /^\d{4}-\d{2}-\d{2}$/.test(expires);

    if (!isCalendarDate) {
      throw new Error(`${customCodeLabel}.expires must be a date such as 2027-01-31.`);
    }

    customCodes[customCode] = { count: Number(count), expires };
  }

  return customCodes;
}

function requirePriceAmount(fields: Record<string, unknown>, label: string): string {
  const amount = requireString(fields, 'amount', label);
  const isAmountValid = isPriceAmount(amount);

  if (!isAmountValid) {
    throw new Error(`${label} must be a number such as 4.99, not ${amount}.`);
  }

  return amount;
}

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
  const hasNoIosApp = iosApp == null;

  if (hasNoIosApp) {
    return null;
  }

  const plannedGroups = iosApp.subscriptionGroups;
  const hasNoPlannedGroups = plannedGroups == null;

  if (hasNoPlannedGroups) {
    return null;
  }

  const client = await storeAccess.getAppleClient();
  const appleApp = await client.findApp(iosApp.bundleId);
  const liveGroupIdsByName = await listLiveGroupIds(client, appleApp.id);
  const groupUpserts = await Promise.all(
    Object.entries(plannedGroups).map(async function findGroupUpsert([groupName, plannedGroup]) {
      const liveGroup = await getLiveGroup(client, liveGroupIdsByName.get(groupName));

      return listGroupChanges(client, groupName, liveGroup, plannedGroup);
    }),
  );
  const filteringChangedGroups = groupUpserts.filter(function isChangedGroup(groupUpsert) {
    return groupUpsert.changes.length > 0;
  });
  const changes = filteringChangedGroups.flatMap(function pickChanges(groupUpsert) {
    return groupUpsert.changes;
  });

  async function applyChanges(): Promise<void> {
    for (const groupUpsert of filteringChangedGroups) {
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

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-subscriptiongroups */
async function listLiveGroupIds(
  client: AppleReleaseClient,
  appId: string,
): Promise<Map<string, string>> {
  const groupsDocument = await client.request(
    'GET',
    `/apps/${appId}/subscriptionGroups?fields[subscriptionGroups]=referenceName&limit=${LIST_PAGE_SIZE}`,
  );
  const liveGroupIdsByName = new Map<string, string>();

  for (const liveGroup of pickResources(groupsDocument)) {
    const referenceName = pickAttribute(liveGroup, 'referenceName');
    const hasReferenceName = referenceName != null;

    if (hasReferenceName) {
      liveGroupIdsByName.set(referenceName, liveGroup.id);
    }
  }

  return liveGroupIdsByName;
}

/**
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-subscriptiongroups-_id_-subscriptiongrouplocalizations
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-subscriptiongroups-_id_-subscriptions
 */
async function getLiveGroup(
  client: AppleReleaseClient,
  groupId: string | undefined,
): Promise<LiveGroup | null> {
  const isNewGroup = groupId == null;

  if (isNewGroup) {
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
    const hasProductId = productId != null;

    if (hasProductId) {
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
  client: AppleReleaseClient,
  localizationsPath: string,
): Promise<Map<string, LiveLocalization>> {
  const localizationsDocument = await client.request('GET', localizationsPath);
  const localizationsByLocale = new Map<string, LiveLocalization>();

  for (const liveLocalization of pickResources(localizationsDocument)) {
    const locale = pickAttribute(liveLocalization, 'locale');
    const hasLocale = locale != null;

    if (hasLocale) {
      localizationsByLocale.set(locale, {
        id: liveLocalization.id,
        name: pickAttribute(liveLocalization, 'name'),
        description: pickAttribute(liveLocalization, 'description'),
      });
    }
  }

  return localizationsByLocale;
}

async function listGroupChanges(
  client: AppleReleaseClient,
  groupName: string,
  liveGroup: LiveGroup | null,
  plannedGroup: AppleSubscriptionGroup,
): Promise<GroupUpsert> {
  const changes: StoreChange[] = [];
  const isNewGroup = liveGroup == null;

  if (isNewGroup) {
    changes.push({ field: `${groupName}.referenceName`, live: null, planned: groupName });
  }

  for (const [locale, plannedLocalization] of Object.entries(plannedGroup.localizations)) {
    const liveName = liveGroup?.localizationsByLocale.get(locale)?.name ?? null;
    const isNameChanged = liveName != plannedLocalization.name;

    if (isNameChanged) {
      changes.push({
        field: `${groupName}.${locale}.name`,
        live: liveName,
        planned: plannedLocalization.name,
      });
    }
  }

  const subscriptionUpserts = await Promise.all(
    Object.entries(plannedGroup.subscriptions).map(async function findSubscriptionUpsert([
      productId,
      plannedSubscription,
    ]) {
      const liveSubscription = await getLiveSubscription(
        client,
        liveGroup?.subscriptionsByProductId.get(productId),
        plannedSubscription,
      );

      return listSubscriptionChanges(
        `${SUBSCRIPTION_GROUPS_LABEL}.${groupName}.subscriptions.${productId}`,
        productId,
        liveSubscription,
        plannedSubscription,
      );
    }),
  );

  for (const subscriptionUpsert of subscriptionUpserts) {
    changes.push(...subscriptionUpsert.changes);
  }

  return { groupName, liveGroup, plannedGroup, changes, subscriptionUpserts };
}

async function getLiveSubscription(
  client: AppleReleaseClient,
  summary: LiveSubscriptionSummary | undefined,
  plannedSubscription: AppleSubscription,
): Promise<LiveSubscription | null> {
  const isNewSubscription = summary == null;

  if (isNewSubscription) {
    return null;
  }

  const territory = plannedSubscription.price.territory;
  const [localizationsByLocale, livePrice, liveOffer] = await Promise.all([
    listLiveLocalizations(
      client,
      `/subscriptions/${summary.id}/subscriptionLocalizations?fields[subscriptionLocalizations]=name,locale,description&limit=${LIST_PAGE_SIZE}`,
    ),
    getLivePrice(client, summary.id, territory),
    getLiveOffer(client, summary.id, territory, plannedSubscription.introductoryOffer),
  ]);

  return { summary, localizationsByLocale, livePrice, liveOffer };
}

/**
 * The customer price in force today in the territory, or null when the subscription has none.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-subscriptions-_id_-prices
 */
async function getLivePrice(
  client: AppleReleaseClient,
  subscriptionId: string,
  territory: string,
): Promise<string | null> {
  const pricesDocument = await client.request(
    'GET',
    `/subscriptions/${subscriptionId}/prices?filter[territory]=${encodeURIComponent(territory)}&include=subscriptionPricePoint&fields[subscriptionPrices]=startDate,subscriptionPricePoint&fields[subscriptionPricePoints]=customerPrice&limit=${LIST_PAGE_SIZE}`,
  );
  const today = new Date().toISOString().slice(0, 10);
  const filteringStartedPrices = listDocumentResources(pricesDocument).filter(
    function hasStarted(priceFields) {
      const startDate = pickListedAttribute(priceFields, 'startDate');

      return startDate == null || startDate <= today;
    },
  );

  // A price without a start date is the first one, so the latest start is the one in force.
  filteringStartedPrices.sort(function compareStartDates(firstPrice, secondPrice) {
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

  const currentPrice = filteringStartedPrices.at(-1);
  const hasNoCurrentPrice = currentPrice == null;

  if (hasNoCurrentPrice) {
    return null;
  }

  return findIncludedCustomerPrice(
    pricesDocument,
    currentPrice,
    'subscriptionPricePoint',
    'subscriptionPricePoints',
  );
}

/**
 * The introductory offer still running in the territory; read only when one is planned.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-subscriptions-_id_-introductoryoffers
 */
async function getLiveOffer(
  client: AppleReleaseClient,
  subscriptionId: string,
  territory: string,
  plannedOffer: IntroductoryOffer | null,
): Promise<OfferTerms | null> {
  const hasNoPlannedOffer = plannedOffer == null;

  if (hasNoPlannedOffer) {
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
  const hasNoRunningOffer = runningOffer == null;

  if (hasNoRunningOffer) {
    return null;
  }

  return {
    mode: pickListedAttribute(runningOffer, 'offerMode'),
    duration: pickListedAttribute(runningOffer, 'duration'),
    periods: pickPeriodCount(runningOffer),
    amount: findIncludedCustomerPrice(
      offersDocument,
      runningOffer,
      'subscriptionPricePoint',
      'subscriptionPricePoints',
    ),
  };
}

function pickPeriodCount(offerFields: Record<string, unknown>): number | null {
  const attributes = pickFields(offerFields['attributes']);
  const hasNoAttributes = attributes == null;

  if (hasNoAttributes) {
    return null;
  }

  const periods = attributes['numberOfPeriods'];
  const isPeriodCount = typeof periods == 'number';

  if (!isPeriodCount) {
    return null;
  }

  return periods;
}

function listSubscriptionChanges(
  label: string,
  productId: string,
  liveSubscription: LiveSubscription | null,
  plannedSubscription: AppleSubscription,
): SubscriptionUpsert {
  const changes: StoreChange[] = [];
  const liveSummary = liveSubscription?.summary ?? null;
  const liveReferenceName = liveSummary?.referenceName ?? null;
  const isReferenceNameChanged = liveReferenceName != plannedSubscription.referenceName;

  if (isReferenceNameChanged) {
    changes.push({
      field: `${productId}.referenceName`,
      live: liveReferenceName,
      planned: plannedSubscription.referenceName,
    });
  }

  const livePeriod = liveSummary?.period ?? null;
  const isPeriodChanged = livePeriod != plannedSubscription.period;

  if (isPeriodChanged) {
    changes.push({
      field: `${productId}.period`,
      live: livePeriod,
      planned: plannedSubscription.period,
    });
  }

  for (const [locale, plannedLocalization] of Object.entries(plannedSubscription.localizations)) {
    const liveLocalization = liveSubscription?.localizationsByLocale.get(locale);
    const liveName = liveLocalization?.name ?? null;
    const liveDescription = liveLocalization?.description ?? null;
    const isNameChanged = liveName != plannedLocalization.name;
    const isDescriptionChanged = liveDescription != plannedLocalization.description;

    if (isNameChanged) {
      changes.push({
        field: `${productId}.${locale}.name`,
        live: liveName,
        planned: plannedLocalization.name,
      });
    }

    if (isDescriptionChanged) {
      changes.push({
        field: `${productId}.${locale}.description`,
        live: liveDescription,
        planned: plannedLocalization.description,
      });
    }
  }

  const plannedPrice = plannedSubscription.price;
  const livePrice = liveSubscription?.livePrice ?? null;
  const isPriceChanged = livePrice == null || Number(livePrice) != Number(plannedPrice.amount);

  if (isPriceChanged) {
    let livePriceLabel: string | null = null;
    const hasLivePrice = livePrice != null;

    if (hasLivePrice) {
      livePriceLabel = `${livePrice} ${plannedPrice.territory}`;
    }

    changes.push({
      field: `${productId}.price`,
      live: livePriceLabel,
      planned: `${plannedPrice.amount} ${plannedPrice.territory}`,
    });
  }

  const plannedOffer = plannedSubscription.introductoryOffer;
  const hasPlannedOffer = plannedOffer != null;

  if (hasPlannedOffer) {
    const liveOffer = liveSubscription?.liveOffer ?? null;
    const plannedOfferLabel = createOfferTermsLabel(plannedOffer);
    const hasLiveOffer = liveOffer != null;

    if (!hasLiveOffer) {
      changes.push({
        field: `${productId}.introductoryOffer`,
        live: null,
        planned: plannedOfferLabel,
      });
    }

    const liveOfferLabel = createOfferTermsLabel(liveOffer);
    const isOfferChanged = hasLiveOffer && liveOfferLabel != plannedOfferLabel;

    if (isOfferChanged) {
      throw new Error(
        `${label}.introductoryOffer is ${plannedOfferLabel}, but App Store Connect has ${liveOfferLabel}. Apple cannot edit an introductory offer; delete it in App Store Connect, then run sync again.`,
      );
    }
  }

  return { productId, label, liveSubscription, plannedSubscription, changes };
}

/** Offer terms as one line, such as "FREE_TRIAL ONE_WEEK x1" or "PAY_AS_YOU_GO ONE_MONTH x3 at 0.99". */
export function createOfferTermsLabel(offerTerms: OfferTerms | null): string {
  const hasNoOfferTerms = offerTerms == null;

  if (hasNoOfferTerms) {
    return 'none';
  }

  const termsLabel = `${offerTerms.mode} ${offerTerms.duration} x${offerTerms.periods}`;
  const isFreeTrial = offerTerms.mode == 'FREE_TRIAL';
  const hasNoAmount = offerTerms.amount == null;

  if (isFreeTrial || hasNoAmount) {
    return termsLabel;
  }

  return `${termsLabel} at ${Number(offerTerms.amount)}`;
}

function hasFieldChange(subscriptionUpsert: SubscriptionUpsert, fieldName: string): boolean {
  const changedField = `${subscriptionUpsert.productId}.${fieldName}`;

  return subscriptionUpsert.changes.some(function isFieldChange(change) {
    return change.field == changedField;
  });
}

async function saveSubscriptionGroup(
  client: AppleReleaseClient,
  appId: string,
  groupUpsert: GroupUpsert,
): Promise<void> {
  const groupId = await getGroupIdToEdit(client, appId, groupUpsert);

  for (const [locale, plannedLocalization] of Object.entries(
    groupUpsert.plannedGroup.localizations,
  )) {
    const liveLocalization = groupUpsert.liveGroup?.localizationsByLocale.get(locale) ?? null;
    const isNameChanged = liveLocalization?.name != plannedLocalization.name;

    if (isNameChanged) {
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

  const filteringChangedSubscriptions = groupUpsert.subscriptionUpserts.filter(
    function isChangedSubscription(subscriptionUpsert) {
      return subscriptionUpsert.changes.length > 0;
    },
  );

  for (const subscriptionUpsert of filteringChangedSubscriptions) {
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
  const hasLiveGroup = liveGroup != null;

  if (hasLiveGroup) {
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
    await setTerritoryPrice(client, subscriptionId, equalPrice, hasLivePrice);
  }

  const plannedOffer = plannedSubscription.introductoryOffer;
  const hasPlannedOffer = plannedOffer != null;

  if (hasPlannedOffer) {
    for (const equalOfferPrice of equalOfferPrices) {
      // biome-ignore lint/performance/noAwaitInLoops: one territory at a time, so a failure stops at a known territory.
      await createTerritoryOffer(client, subscriptionId, plannedOffer, equalOfferPrice);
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
  const hasLiveSubscription = liveSubscription != null;

  if (hasLiveSubscription) {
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

/** The price point of every territory for the planned price, or none when the price did not change. */
async function listChangedEqualPrices(
  client: AppleReleaseClient,
  subscriptionId: string,
  subscriptionUpsert: SubscriptionUpsert,
): Promise<EqualPricePoint[]> {
  const isPriceChanged = hasFieldChange(subscriptionUpsert, 'price');

  if (!isPriceChanged) {
    return [];
  }

  const plannedPrice = subscriptionUpsert.plannedSubscription.price;
  const pricePointId = await findPricePointId(
    client,
    subscriptionId,
    `${subscriptionUpsert.label}.price`,
    plannedPrice.territory,
    plannedPrice.amount,
  );

  return listEqualPricePoints(client, plannedPrice.territory, pricePointId);
}

/**
 * The price point of every territory for a new offer, or none when no offer is new. A free
 * trial has no price, so its territories come from the base price.
 */
async function listNewOfferPrices(
  client: AppleReleaseClient,
  subscriptionId: string,
  subscriptionUpsert: SubscriptionUpsert,
): Promise<EqualPricePoint[]> {
  const isOfferNew = hasFieldChange(subscriptionUpsert, 'introductoryOffer');

  if (!isOfferNew) {
    return [];
  }

  const plannedSubscription = subscriptionUpsert.plannedSubscription;
  const territory = plannedSubscription.price.territory;
  let offerAmount = plannedSubscription.price.amount;
  const plannedOfferAmount = plannedSubscription.introductoryOffer?.amount ?? null;
  const hasPlannedOfferAmount = plannedOfferAmount != null;

  if (hasPlannedOfferAmount) {
    offerAmount = plannedOfferAmount;
  }

  const pricePointId = await findPricePointId(
    client,
    subscriptionId,
    `${subscriptionUpsert.label}.introductoryOffer`,
    territory,
    offerAmount,
  );

  return listEqualPricePoints(client, territory, pricePointId);
}

/**
 * Apple sells at fixed price tiers, so the amount must equal one tier of the territory.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-subscriptions-_id_-pricepoints
 */
export async function findPricePointId(
  client: AppleReleaseClient,
  subscriptionId: string,
  label: string,
  territory: string,
  amount: string,
): Promise<string> {
  const pricePointsDocument = await client.request(
    'GET',
    `/subscriptions/${subscriptionId}/pricePoints?filter[territory]=${encodeURIComponent(territory)}&fields[subscriptionPricePoints]=customerPrice&limit=${PRICE_POINTS_PAGE_SIZE}`,
  );
  const plannedAmount = Number(amount);
  const pricePoint = pickResources(pricePointsDocument).find(function isPlannedTier(candidate) {
    const customerPrice = pickAttribute(candidate, 'customerPrice');

    return customerPrice != null && Number(customerPrice) == plannedAmount;
  });
  const hasNoPricePoint = pricePoint == null;

  if (hasNoPricePoint) {
    throw new Error(
      `${label}: Apple has no ${amount} price in ${territory}. Pick an Apple price tier.`,
    );
  }

  return pricePoint.id;
}

/**
 * The base price point and the price points Apple sets as equal in every other territory.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-subscriptionpricepoints-_id_-equalizations
 */
export async function listEqualPricePoints(
  client: AppleReleaseClient,
  baseTerritory: string,
  basePricePointId: string,
): Promise<EqualPricePoint[]> {
  const equalizationsDocument: AppleDocument = await client.request(
    'GET',
    `/subscriptionPricePoints/${basePricePointId}/equalizations?include=territory&fields[subscriptionPricePoints]=territory&fields[territories]=currency&limit=${PRICE_POINTS_PAGE_SIZE}`,
  );
  const equalPricePoints: EqualPricePoint[] = [
    { territory: baseTerritory, pricePointId: basePricePointId },
  ];

  for (const pricePointFields of listDocumentResources(equalizationsDocument)) {
    const territory = pickRelationshipId(pricePointFields, 'territory');
    const pricePointId = pricePointFields['id'];
    const hasTerritory = territory != null && typeof pricePointId == 'string';

    if (hasTerritory) {
      equalPricePoints.push({ territory, pricePointId });
    }
  }

  return equalPricePoints;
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
  const isNewLocalization = liveLocalization == null;

  if (isNewLocalization) {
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

/**
 * Sets the price from today; current subscribers keep their price when one already exists.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-subscriptionprices
 */
async function setTerritoryPrice(
  client: AppleReleaseClient,
  subscriptionId: string,
  equalPrice: EqualPricePoint,
  hasLivePrice: boolean,
): Promise<void> {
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

/** @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-subscriptionintroductoryoffers */
async function createTerritoryOffer(
  client: AppleReleaseClient,
  subscriptionId: string,
  plannedOffer: IntroductoryOffer,
  equalOfferPrice: EqualPricePoint,
): Promise<void> {
  const relationships: Record<string, unknown> = {
    subscription: { data: { type: 'subscriptions', id: subscriptionId } },
    territory: { data: { type: 'territories', id: equalOfferPrice.territory } },
  };
  const isPaidOffer = plannedOffer.mode != 'FREE_TRIAL';

  if (isPaidOffer) {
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
