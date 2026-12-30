import { requireFields, requireKnownFields, requireStringFields } from '#src/unknown-fields';

/** @see https://developer.apple.com/documentation/appstoreconnectapi/appinfolocalizationupdaterequest/data-data.dictionary/attributes-data.dictionary */
export const APP_INFO_LISTING_FIELDS = [
  'name',
  'subtitle',
  'privacyPolicyUrl',
  'privacyChoicesUrl',
] as const;

/** @see https://developer.apple.com/documentation/appstoreconnectapi/appstoreversionlocalizationupdaterequest/data-data.dictionary/attributes-data.dictionary */
export const VERSION_LISTING_FIELDS = [
  'description',
  'keywords',
  'promotionalText',
  'marketingUrl',
  'supportUrl',
  'whatsNew',
] as const;

export const STORE_LISTING_LABEL = 'ios.listing';

export type AppInfoListingField = (typeof APP_INFO_LISTING_FIELDS)[number];

export type VersionListingField = (typeof VERSION_LISTING_FIELDS)[number];

export type AppInfoListing = Partial<Record<AppInfoListingField, string>>;

export type AppStoreVersionListing = Partial<Record<VersionListingField, string>>;

export interface AppleLocaleListing {
  appInfo?: AppInfoListing;
  appStoreVersion?: AppStoreVersionListing;
}

/** Keyed by App Store locale, such as en-US. */
export type AppleStoreListing = Record<string, AppleLocaleListing>;

export function parseAppleStoreListing(candidate: unknown): AppleStoreListing | undefined {
  if (candidate == null) {
    return undefined;
  }

  const listingByLocale = requireFields(candidate, STORE_LISTING_LABEL);
  const storeListing: AppleStoreListing = {};

  for (const [locale, localeCandidate] of Object.entries(listingByLocale)) {
    const localeLabel = `${STORE_LISTING_LABEL}.${locale}`;
    const localeFields = requireKnownFields(
      localeCandidate,
      ['appInfo', 'appStoreVersion'],
      localeLabel,
    );
    const localeListing: AppleLocaleListing = {};

    if (localeFields['appInfo'] != null) {
      localeListing.appInfo = requireStringFields(
        localeFields['appInfo'],
        APP_INFO_LISTING_FIELDS,
        `${localeLabel}.appInfo`,
      );
    }

    if (localeFields['appStoreVersion'] != null) {
      localeListing.appStoreVersion = requireStringFields(
        localeFields['appStoreVersion'],
        VERSION_LISTING_FIELDS,
        `${localeLabel}.appStoreVersion`,
      );
    }

    storeListing[locale] = localeListing;
  }

  return storeListing;
}
