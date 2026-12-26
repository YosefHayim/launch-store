// App Store listing text that launch keeps in line with launch.config.ts: per locale,
// the app name, subtitle, and privacy links of the app info, and the description,
// keywords, promotional text, links, and "What's New" of the version being prepared.

import { findApp } from '#src/apple/apps';
import { findEditableVersion } from '#src/apple/app-versions';
import type { LaunchSettings } from '#src/settings/launch-settings';
import type {
  CapturedStoreSettings,
  StoreAccess,
  StoreSurface,
  SurfacePlan,
} from '#src/store-sync/store-surface';
import { pickAttribute, type AppleResource } from '#src/apple/documents';
import { getAppInfoSnapshot, getVersionIdToEdit } from '#src/apple/submission-details/live-state';
import { listVersionChanges, listVersionEditBlockers } from '#src/apple/submission-details/changes';
import { requireEditableAppInfo } from '#src/apple/submission-details/surface';
import {
  listAppInfoLocalizations,
  listVersionLocalizations,
} from '#src/apple/store-listing/live-state';
import { listListingChanges, type PlannedLocaleListing } from '#src/apple/store-listing/changes';
import { saveLocalizations } from '#src/apple/store-listing/save';
import {
  type AppleStoreListing,
  APP_INFO_LISTING_FIELDS,
  VERSION_LISTING_FIELDS,
  STORE_LISTING_LABEL,
} from '#src/apple/store-listing/settings';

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

  if (iosApp == null) {
    return null;
  }

  const storeListing = iosApp.listing;

  if (storeListing == null) {
    return null;
  }

  const plannedAppInfoListings = listPlannedAppInfoListings(storeListing);
  const plannedVersionListings = listPlannedVersionListings(storeListing);
  const client = await storeAccess.getAppleClient();
  const appleApp = await findApp(client, iosApp.bundleId);
  const [appInfo, editableVersion] = await Promise.all([
    getAppInfoSnapshot(client, appleApp.id),
    findEditableVersion(client, appleApp.id, iosApp.version),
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
  const manualBlockers = listVersionEditBlockers({
    editableVersion,
    appInfo,
    version: iosApp.version,
    hasChanges: changes.length > 0,
  });

  async function applyChanges(): Promise<void> {
    const versionId = await getVersionIdToEdit({
      client,
      appId: appleApp.id,
      editableVersion,
      settings,
    });

    if (appInfoChanges.length > 0) {
      // A new version gets a new app info, so the plan's snapshot may be stale.
      const editableAppInfo = await getAppInfoSnapshot(client, appleApp.id);

      requireEditableAppInfo(editableAppInfo);

      const editableAppInfoLocalizations = await listAppInfoLocalizations(
        client,
        editableAppInfo.id,
      );

      await saveLocalizations({
        client,
        plannedListings: plannedAppInfoListings,
        localizationsByLocale: editableAppInfoLocalizations,
        localizationParent: {
          localizationType: 'appInfoLocalizations',
          relationshipName: 'appInfo',
          parentType: 'appInfos',
          parentId: editableAppInfo.id,
        },
      });
    }

    if (versionListingChanges.length > 0) {
      // A new version copies the localizations of the version before it.
      const editableVersionLocalizations = await listVersionLocalizations(client, versionId);

      await saveLocalizations({
        client,
        plannedListings: plannedVersionListings,
        localizationsByLocale: editableVersionLocalizations,
        localizationParent: {
          localizationType: 'appStoreVersionLocalizations',
          relationshipName: 'appStoreVersion',
          parentType: 'appStoreVersions',
          parentId: versionId,
        },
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

  if (iosApp == null) {
    throw new Error('launch.config.ts has no ios app, so there is no App Store listing to save.');
  }

  const client = await storeAccess.getAppleClient();
  const appleApp = await findApp(client, iosApp.bundleId);
  const [appInfo, editableVersion] = await Promise.all([
    getAppInfoSnapshot(client, appleApp.id),
    findEditableVersion(client, appleApp.id, iosApp.version),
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

    if (liveField != null) {
      listingFields[listingFieldName] = liveField;
    }
  }

  return listingFields;
}

function listPlannedAppInfoListings(storeListing: AppleStoreListing): PlannedLocaleListing[] {
  return Object.entries(storeListing).flatMap(function pickAppInfoListing([locale, localeListing]) {
    const appInfoListing = localeListing.appInfo;

    if (appInfoListing == null) {
      return [];
    }

    return [{ locale, plannedFields: appInfoListing }];
  });
}

function listPlannedVersionListings(storeListing: AppleStoreListing): PlannedLocaleListing[] {
  return Object.entries(storeListing).flatMap(function pickVersionListing([locale, localeListing]) {
    const versionListing = localeListing.appStoreVersion;

    if (versionListing == null) {
      return [];
    }

    return [{ locale, plannedFields: versionListing }];
  });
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
