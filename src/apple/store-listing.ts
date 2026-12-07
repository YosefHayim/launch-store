// App Store listing text that launch keeps in line with launch.config.ts: per locale,
// the app name, subtitle, and privacy links of the app info, and the description,
// keywords, promotional text, links, and "What's New" of the version being prepared.

import type { LaunchSettings } from '#src/settings/launch-settings';
import type {
  CapturedStoreSettings,
  StoreAccess,
  StoreChange,
  StoreSurface,
  SurfacePlan,
} from '#src/store-sync/store-surface';
import { requireFields, requireStringFields } from '#src/unknown-fields';
import {
  pickAttribute,
  pickResources,
  type AppleReleaseClient,
  type AppleResource,
} from '#src/apple/client';
import {
  getAppInfoSnapshot,
  getVersionIdToEdit,
  listVersionChanges,
  listVersionEditBlockers,
  requireEditableAppInfo,
} from '#src/apple/submission-details';

/** @see https://developer.apple.com/documentation/appstoreconnectapi/appinfolocalizationupdaterequest/data-data.dictionary/attributes-data.dictionary */
const APP_INFO_LISTING_FIELDS = [
  'name',
  'subtitle',
  'privacyPolicyUrl',
  'privacyChoicesUrl',
] as const;

/** @see https://developer.apple.com/documentation/appstoreconnectapi/appstoreversionlocalizationupdaterequest/data-data.dictionary/attributes-data.dictionary */
const VERSION_LISTING_FIELDS = [
  'description',
  'keywords',
  'promotionalText',
  'marketingUrl',
  'supportUrl',
  'whatsNew',
] as const;

const STORE_LISTING_LABEL = 'ios.listing';

/** Both list endpoints allow at most 200 localizations per page. */
const LOCALIZATION_PAGE_SIZE = 200;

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

/** The listing fields launch.config.ts declares for one locale of one resource. */
interface PlannedLocaleListing {
  locale: string;
  plannedFields: Partial<Record<string, string>>;
}

/** Where a new localization belongs: an app info or an App Store version. */
interface LocalizationParent {
  localizationType: 'appInfoLocalizations' | 'appStoreVersionLocalizations';
  relationshipName: 'appInfo' | 'appStoreVersion';
  parentType: 'appInfos' | 'appStoreVersions';
  parentId: string;
}

export function parseAppleStoreListing(candidate: unknown): AppleStoreListing | null {
  const isMissing = candidate == null;

  if (isMissing) {
    return null;
  }

  const listingByLocale = requireFields(candidate, STORE_LISTING_LABEL);
  const storeListing: AppleStoreListing = {};

  for (const [locale, localeCandidate] of Object.entries(listingByLocale)) {
    const localeLabel = `${STORE_LISTING_LABEL}.${locale}`;
    const localeFields = requireFields(localeCandidate, localeLabel);
    const localeListing: AppleLocaleListing = {};
    const hasAppInfo = localeFields['appInfo'] != null;

    if (hasAppInfo) {
      localeListing.appInfo = requireStringFields(
        localeFields['appInfo'],
        APP_INFO_LISTING_FIELDS,
        `${localeLabel}.appInfo`,
      );
    }

    const hasAppStoreVersion = localeFields['appStoreVersion'] != null;

    if (hasAppStoreVersion) {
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

export const appleStoreListingSurface: StoreSurface = {
  name: 'storeListing',
  store: 'apple',
  planChanges: planAppleStoreListing,
  captureLiveSettings: captureAppleStoreListing,
};

async function planAppleStoreListing(
  settings: LaunchSettings,
  storeAccess: StoreAccess,
): Promise<SurfacePlan | null> {
  const iosApp = settings.ios;
  const hasNoIosApp = iosApp == null;

  if (hasNoIosApp) {
    return null;
  }

  const storeListing = iosApp.listing;
  const hasNoStoreListing = storeListing == null;

  if (hasNoStoreListing) {
    return null;
  }

  const plannedAppInfoListings = listPlannedAppInfoListings(storeListing);
  const plannedVersionListings = listPlannedVersionListings(storeListing);
  const client = await storeAccess.getAppleClient();
  const appleApp = await client.findApp(iosApp.bundleId);
  const [appInfo, editableVersion] = await Promise.all([
    getAppInfoSnapshot(client, appleApp.id),
    client.findEditableVersion(appleApp.id, iosApp.version),
  ]);
  const [appInfoLocalizations, versionLocalizations] = await Promise.all([
    listAppInfoLocalizations(client, appInfo.id),
    listVersionLocalizations(client, editableVersion?.id ?? null),
  ]);

  requireNameForNewAppInfoLocales(plannedAppInfoListings, appInfoLocalizations);

  const appInfoChanges = listListingChanges(plannedAppInfoListings, appInfoLocalizations);
  const versionListingChanges = listListingChanges(plannedVersionListings, versionLocalizations);
  const versionChanges = listVersionChanges(editableVersion, iosApp.version);
  const changes = [...versionChanges, ...appInfoChanges, ...versionListingChanges];
  const manualBlockers = listVersionEditBlockers(
    editableVersion,
    appInfo,
    iosApp.version,
    changes.length > 0,
  );

  async function applyChanges(): Promise<void> {
    const versionId = await getVersionIdToEdit(client, appleApp.id, editableVersion, settings);
    const hasAppInfoChanges = appInfoChanges.length > 0;

    if (hasAppInfoChanges) {
      // A new version gets a new app info, so the plan's snapshot may be stale.
      const editableAppInfo = await getAppInfoSnapshot(client, appleApp.id);

      requireEditableAppInfo(editableAppInfo);

      const editableAppInfoLocalizations = await listAppInfoLocalizations(
        client,
        editableAppInfo.id,
      );

      await saveLocalizations(client, plannedAppInfoListings, editableAppInfoLocalizations, {
        localizationType: 'appInfoLocalizations',
        relationshipName: 'appInfo',
        parentType: 'appInfos',
        parentId: editableAppInfo.id,
      });
    }

    const hasVersionListingChanges = versionListingChanges.length > 0;

    if (hasVersionListingChanges) {
      // A new version copies the localizations of the version before it.
      const editableVersionLocalizations = await listVersionLocalizations(client, versionId);

      await saveLocalizations(client, plannedVersionListings, editableVersionLocalizations, {
        localizationType: 'appStoreVersionLocalizations',
        relationshipName: 'appStoreVersion',
        parentType: 'appStoreVersions',
        parentId: versionId,
      });
    }
  }

  return {
    surface: appleStoreListingSurface.name,
    store: 'apple',
    changes,
    manualBlockers,
    applyChanges,
  };
}

/** Reads every live locale of the app info and of the version being prepared. */
async function captureAppleStoreListing(
  settings: LaunchSettings,
  storeAccess: StoreAccess,
): Promise<CapturedStoreSettings> {
  const iosApp = settings.ios;
  const hasNoIosApp = iosApp == null;

  if (hasNoIosApp) {
    throw new Error('launch.config.ts has no ios app, so there is no App Store listing to save.');
  }

  const client = await storeAccess.getAppleClient();
  const appleApp = await client.findApp(iosApp.bundleId);
  const [appInfo, editableVersion] = await Promise.all([
    getAppInfoSnapshot(client, appleApp.id),
    client.findEditableVersion(appleApp.id, iosApp.version),
  ]);
  const [appInfoLocalizations, versionLocalizations] = await Promise.all([
    listAppInfoLocalizations(client, appInfo.id),
    listVersionLocalizations(client, editableVersion?.id ?? null),
  ]);
  const storeListing: AppleStoreListing = {};

  for (const [locale, localization] of appInfoLocalizations) {
    storeListing[locale] = { appInfo: pickListingFields(localization, APP_INFO_LISTING_FIELDS) };
  }

  for (const [locale, localization] of versionLocalizations) {
    storeListing[locale] = {
      ...storeListing[locale],
      appStoreVersion: pickListingFields(localization, VERSION_LISTING_FIELDS),
    };
  }

  return { ios: { listing: storeListing } };
}

/** The listing fields a localization has text for; empty fields stay out. */
function pickListingFields<ListingField extends string>(
  localization: AppleResource,
  listingFieldNames: readonly ListingField[],
): Partial<Record<ListingField, string>> {
  const listingFields: Partial<Record<ListingField, string>> = {};

  for (const listingFieldName of listingFieldNames) {
    const liveField = pickAttribute(localization, listingFieldName);
    const hasLiveField = liveField != null;

    if (hasLiveField) {
      listingFields[listingFieldName] = liveField;
    }
  }

  return listingFields;
}

function listPlannedAppInfoListings(storeListing: AppleStoreListing): PlannedLocaleListing[] {
  return Object.entries(storeListing).flatMap(function pickAppInfoListing([locale, localeListing]) {
    const appInfoListing = localeListing.appInfo;
    const hasNoAppInfoListing = appInfoListing == null;

    if (hasNoAppInfoListing) {
      return [];
    }

    return [{ locale, plannedFields: appInfoListing }];
  });
}

function listPlannedVersionListings(storeListing: AppleStoreListing): PlannedLocaleListing[] {
  return Object.entries(storeListing).flatMap(function pickVersionListing([locale, localeListing]) {
    const versionListing = localeListing.appStoreVersion;
    const hasNoVersionListing = versionListing == null;

    if (hasNoVersionListing) {
      return [];
    }

    return [{ locale, plannedFields: versionListing }];
  });
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-appinfos-_id_-appinfolocalizations */
function listAppInfoLocalizations(
  client: AppleReleaseClient,
  appInfoId: string,
): Promise<Map<string, AppleResource>> {
  return listLocalizationsByLocale(
    client,
    `/appInfos/${appInfoId}/appInfoLocalizations?limit=${LOCALIZATION_PAGE_SIZE}`,
  );
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-appstoreversions-_id_-appstoreversionlocalizations */
export async function listVersionLocalizations(
  client: AppleReleaseClient,
  versionId: string | null,
): Promise<Map<string, AppleResource>> {
  const hasNoVersion = versionId == null;

  // ensureVersion creates the version during apply; until then it has no localizations.
  if (hasNoVersion) {
    return new Map();
  }

  return listLocalizationsByLocale(
    client,
    `/appStoreVersions/${versionId}/appStoreVersionLocalizations?limit=${LOCALIZATION_PAGE_SIZE}`,
  );
}

async function listLocalizationsByLocale(
  client: AppleReleaseClient,
  path: string,
): Promise<Map<string, AppleResource>> {
  const localizationsDocument = await client.request('GET', path);
  const localizationsByLocale = new Map<string, AppleResource>();

  for (const localization of pickResources(localizationsDocument)) {
    const locale = pickAttribute(localization, 'locale');
    const hasLocale = locale != null;

    if (hasLocale) {
      localizationsByLocale.set(locale, localization);
    }
  }

  return localizationsByLocale;
}

/** App Store Connect requires a name to add an app info localization. */
function requireNameForNewAppInfoLocales(
  plannedAppInfoListings: readonly PlannedLocaleListing[],
  appInfoLocalizations: Map<string, AppleResource>,
): void {
  for (const plannedListing of plannedAppInfoListings) {
    const isNewLocale = !appInfoLocalizations.has(plannedListing.locale);
    const hasNoName = plannedListing.plannedFields['name'] == null;

    if (isNewLocale && hasNoName) {
      throw new Error(
        `${STORE_LISTING_LABEL}.${plannedListing.locale}.appInfo.name is required to add the ${plannedListing.locale} localization.`,
      );
    }
  }
}

function listListingChanges(
  plannedListings: readonly PlannedLocaleListing[],
  localizationsByLocale: Map<string, AppleResource>,
): StoreChange[] {
  return plannedListings.flatMap(function listLocaleChanges(plannedListing) {
    const localization = localizationsByLocale.get(plannedListing.locale);

    return listChangedFields(plannedListing, localization).map(function nameLocaleChange(change) {
      return { ...change, field: `${plannedListing.locale}.${change.field}` };
    });
  });
}

function listChangedFields(
  plannedListing: PlannedLocaleListing,
  localization: AppleResource | undefined,
): StoreChange[] {
  return Object.entries(plannedListing.plannedFields).flatMap(function listFieldChange([
    field,
    planned,
  ]) {
    const live = pickAttribute(localization, field);
    const isUnchanged = planned == null || live == planned;

    if (isUnchanged) {
      return [];
    }

    return [{ field, live, planned }];
  });
}

/**
 * @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-appinfolocalizations-_id_
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-appinfolocalizations
 * @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-appstoreversionlocalizations-_id_
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-appstoreversionlocalizations
 */
async function saveLocalizations(
  client: AppleReleaseClient,
  plannedListings: readonly PlannedLocaleListing[],
  localizationsByLocale: Map<string, AppleResource>,
  localizationParent: LocalizationParent,
): Promise<void> {
  const localizationType = localizationParent.localizationType;

  for (const plannedListing of plannedListings) {
    const localization = localizationsByLocale.get(plannedListing.locale);
    const changedFields = listChangedFields(plannedListing, localization);
    const hasNoChangedFields = changedFields.length == 0;

    if (hasNoChangedFields) {
      continue;
    }

    const hasLocalization = localization != null;

    if (hasLocalization) {
      const changedAttributes = Object.fromEntries(
        changedFields.map(function pickChangedAttribute(change) {
          return [change.field, change.planned];
        }),
      );

      // biome-ignore lint/performance/noAwaitInLoops: App Store Connect edits one localization at a time, in order.
      await client.request('PATCH', `/${localizationType}/${localization.id}`, {
        data: { type: localizationType, id: localization.id, attributes: changedAttributes },
      });

      continue;
    }

    await client.request('POST', `/${localizationType}`, {
      data: {
        type: localizationType,
        attributes: { ...plannedListing.plannedFields, locale: plannedListing.locale },
        relationships: {
          [localizationParent.relationshipName]: {
            data: { type: localizationParent.parentType, id: localizationParent.parentId },
          },
        },
      },
    });
  }
}
