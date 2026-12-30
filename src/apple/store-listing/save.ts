import type { AppleRequestClient } from '#src/apple/connection/client';
import type { AppleResource } from '#src/apple/connection/documents';
import {
  type LocalizationParent,
  saveAppleLocalization,
} from '#src/apple/connection/localizations';
import { type PlannedLocaleListing, listChangedFields } from '#src/apple/store-listing/changes';

interface SaveLocalizationsOptions {
  client: AppleRequestClient;
  plannedListings: readonly PlannedLocaleListing[];
  localizationsByLocale: Map<string, AppleResource>;
  localizationType: 'appInfoLocalizations' | 'appStoreVersionLocalizations';
  parent: LocalizationParent;
}

/**
 * @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-appinfolocalizations-_id_
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-appinfolocalizations
 * @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-appstoreversionlocalizations-_id_
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-appstoreversionlocalizations
 */
export async function saveLocalizations({
  client,
  plannedListings,
  localizationsByLocale,
  localizationType,
  parent,
}: SaveLocalizationsOptions): Promise<void> {
  for (const plannedListing of plannedListings) {
    const localization = localizationsByLocale.get(plannedListing.locale);
    const changedFields = listChangedFields(plannedListing, localization);

    if (changedFields.length == 0) {
      continue;
    }

    const changedAttributes = Object.fromEntries(
      changedFields.map(function pickChangedAttribute(change) {
        return [change.field, change.planned];
      }),
    );

    // biome-ignore lint/performance/noAwaitInLoops: App Store Connect edits one localization at a time, in order.
    await saveAppleLocalization(client, {
      type: localizationType,
      locale: plannedListing.locale,
      liveLocalization: localization ?? null,
      attributes: changedAttributes,
      parent,
    });
  }
}
