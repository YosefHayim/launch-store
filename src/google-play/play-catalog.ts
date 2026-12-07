// Listings, prices and paging shared by the Play one-time products and subscriptions surfaces.

import type { androidpublisher_v3 } from '@googleapis/androidpublisher';

import type { StoreChange } from '#src/store-sync/store-surface';
import {
  isPriceAmount,
  requireFields,
  requireString,
  requireStringFields,
} from '#src/unknown-fields';

const NANOS_DIGITS = 9;
const LISTING_FIELDS = ['title', 'description'] as const;
const PRICE_FIELDS = ['currency', 'amount'] as const;

/** The list endpoints allow at most 1000 entries per page. */
export const PLAY_PAGE_SIZE = 1000;

type Money = androidpublisher_v3.Schema$Money;

/** A product's store text in one language. */
export interface PlayProductListing {
  title: string;
  description: string;
}

/** The listing fields Play keeps for one-time products and subscriptions alike. */
interface LivePlayListing {
  languageCode?: string | null;
  title?: string | null;
  description?: string | null;
}

/** A price such as { currency: 'USD', amount: '0.99' }; Play converts it for every region. */
export interface PlayPrice {
  currency: string;
  amount: string;
}

/** One region's price from monetization.convertRegionPrices. */
export interface ConvertedRegionPrice {
  regionCode: string;
  price: Money;
}

/** The USD and EUR prices Play uses for regions it adds later. */
export interface OtherRegionsPrice {
  usdPrice: Money;
  eurPrice: Money;
}

export function parsePlayListings(
  candidate: unknown,
  label: string,
): Record<string, PlayProductListing> {
  const listingsByLanguage = requireFields(candidate, label);
  const listings: Record<string, PlayProductListing> = {};

  for (const [language, listingCandidate] of Object.entries(listingsByLanguage)) {
    const listingLabel = `${label}.${language}`;
    const listingFields = requireStringFields(listingCandidate, LISTING_FIELDS, listingLabel);

    listings[language] = {
      title: requireString(listingFields, 'title', `${listingLabel}.title`),
      description: requireString(listingFields, 'description', `${listingLabel}.description`),
    };
  }

  return listings;
}

export function parsePlayPrice(candidate: unknown, label: string): PlayPrice {
  const priceFields = requireStringFields(candidate, PRICE_FIELDS, label);
  const price = {
    currency: requireString(priceFields, 'currency', `${label}.currency`),
    amount: requireString(priceFields, 'amount', `${label}.amount`),
  };

  // Fails now on an amount Play would reject later.
  createMoney(price, label);

  return price;
}

/** One change per listing field that differs, named "<productId>.<language>.<field>". */
export function listListingChanges(
  productId: string,
  liveListings: LivePlayListing[],
  plannedListings: Record<string, PlayProductListing>,
): StoreChange[] {
  const changes: StoreChange[] = [];

  for (const [language, plannedListing] of Object.entries(plannedListings)) {
    const liveListing = liveListings.find(function isSameLanguage(listing) {
      return listing.languageCode == language;
    });

    for (const fieldName of LISTING_FIELDS) {
      const liveField = liveListing?.[fieldName] ?? null;
      const plannedField = plannedListing[fieldName];
      const isFieldChanged = liveField != plannedField;

      if (isFieldChanged) {
        changes.push({
          field: `${productId}.${language}.${fieldName}`,
          live: liveField,
          planned: plannedField,
        });
      }
    }
  }

  return changes;
}

/** The planned listings plus the live languages launch.config.ts does not list. */
export function mergeListings(
  liveListings: LivePlayListing[],
  plannedListings: Record<string, PlayProductListing>,
): LivePlayListing[] {
  const filteringUnplannedListings = liveListings.filter(function isUnplannedLanguage(listing) {
    const languageCode = listing.languageCode ?? '';

    return !Object.hasOwn(plannedListings, languageCode);
  });
  const listedPlannedListings = Object.entries(plannedListings).map(function createListing([
    languageCode,
    plannedListing,
  ]) {
    return {
      languageCode,
      title: plannedListing.title,
      description: plannedListing.description,
    };
  });

  return [...filteringUnplannedListings, ...listedPlannedListings];
}

/** Turns an amount such as "0.99" into Play's Money: whole units plus billionths. */
export function createMoney(price: PlayPrice, label: string): Money {
  const [wholeUnits = '', fraction = ''] = price.amount.split('.');
  const isAmount = isPriceAmount(price.amount) && fraction.length <= NANOS_DIGITS;

  if (!isAmount) {
    throw new Error(`${label}.amount must be a number such as 0.99, not ${price.amount}.`);
  }

  return {
    currencyCode: price.currency,
    units: String(Number(wholeUnits)),
    nanos: Number(fraction.padEnd(NANOS_DIGITS, '0')),
  };
}

/** Shows Money the way people write prices, such as "0.99 USD". */
export function describeMoney(money: Money): string {
  let fraction = String(money.nanos ?? 0).padStart(NANOS_DIGITS, '0');

  while (fraction.length > 2 && fraction.endsWith('0')) {
    fraction = fraction.slice(0, -1);
  }

  return `${money.units ?? '0'}.${fraction} ${money.currencyCode ?? ''}`.trim();
}

/** The converted price of every region that Play returned with both a code and a price. */
export function listConvertedRegionPrices(
  convertedPrices: androidpublisher_v3.Schema$ConvertRegionPricesResponse,
): ConvertedRegionPrice[] {
  const convertedRegionPrices: ConvertedRegionPrice[] = [];

  for (const regionPrice of Object.values(convertedPrices.convertedRegionPrices ?? {})) {
    const regionCode = regionPrice.regionCode;
    const price = regionPrice.price;
    const hasRegionPrice = regionCode != null && price != null;

    if (hasRegionPrice) {
      convertedRegionPrices.push({ regionCode, price });
    }
  }

  return convertedRegionPrices;
}

export function requireOtherRegionsPrice(
  convertedPrices: androidpublisher_v3.Schema$ConvertRegionPricesResponse,
  label: string,
): OtherRegionsPrice {
  const usdPrice = convertedPrices.convertedOtherRegionsPrice?.usdPrice;
  const eurPrice = convertedPrices.convertedOtherRegionsPrice?.eurPrice;
  const hasOtherRegionsPrice = usdPrice != null && eurPrice != null;

  if (!hasOtherRegionsPrice) {
    throw new Error(`Play returned no price for new regions for ${label}.`);
  }

  return { usdPrice, eurPrice };
}

export function requireRegionsVersion(version: string | null | undefined, label: string): string {
  const hasNoVersion = version == null;

  if (hasNoVersion) {
    throw new Error(`Play returned no regions version for ${label}.`);
  }

  return version;
}

/**
 * Calls listPage for every page, one after another. listPage reads the page for the given
 * token (none for the first page), keeps what it needs, and returns the next page token.
 */
export async function listEveryPage(
  listPage: (pageToken: string | undefined) => Promise<string | null | undefined>,
): Promise<void> {
  let pageToken: string | undefined;

  do {
    // biome-ignore lint/performance/noAwaitInLoops: each page needs the token from the one before.
    const nextPageToken = await listPage(pageToken);
    const hasNextPage = nextPageToken != null && nextPageToken.length > 0;

    pageToken = undefined;

    if (hasNextPage) {
      pageToken = nextPageToken;
    }
  } while (pageToken != null);
}
