import { parseApplePrice, type ApplePrice } from '#src/apple/prices';
import { fitsDigitShape } from '#src/character-checks';
import {
  isPriceAmount,
  requireChoice,
  requireFields,
  requireKnownFields,
  requireString,
  requireStringFields,
} from '#src/unknown-fields';

export const SUBSCRIPTION_GROUPS_LABEL = 'ios.subscriptionGroups';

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

export function parseAppleSubscriptionGroups(
  candidate: unknown,
): AppleSubscriptionGroups | undefined {
  if (candidate == null) {
    return undefined;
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

  if (offerCodes != null) {
    subscription.offerCodes = offerCodes;
  }

  return subscription;
}

function parseIntroductoryOffer(candidate: unknown, label: string): IntroductoryOffer | null {
  if (candidate == null) {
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
  if (candidate == null) {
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
  if (candidate == null) {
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

    if (customCodeFields['expires'] != null) {
      expires = requireString(customCodeFields, 'expires', `${customCodeLabel}.expires`);
    }

    const isCalendarDate = expires == null || fitsDigitShape(expires, '0000-00-00');

    if (!isCalendarDate) {
      throw new Error(`${customCodeLabel}.expires must be a date such as 2027-01-31.`);
    }

    customCodes[customCode] = { count: Number(count), expires };
  }

  return customCodes;
}

function requirePriceAmount(fields: Record<string, unknown>, label: string): string {
  const amount = requireString(fields, 'amount', label);

  if (!isPriceAmount(amount)) {
    throw new Error(`${label} must be a number such as 4.99, not ${amount}.`);
  }

  return amount;
}
