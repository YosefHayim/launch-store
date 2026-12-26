import type { AppleRequestClient } from '#src/apple/client';
import type { AppleResource } from '#src/apple/documents';
import { type PlannedLocaleListing, listChangedFields } from '#src/apple/store-listing/changes';

/** Where a new localization belongs: an app info or an App Store version. */
interface LocalizationParent {
  localizationType: 'appInfoLocalizations' | 'appStoreVersionLocalizations';
  relationshipName: 'appInfo' | 'appStoreVersion';
  parentType: 'appInfos' | 'appStoreVersions';
  parentId: string;
}

interface SaveLocalizationsOptions {
  client: AppleRequestClient;
  plannedListings: readonly PlannedLocaleListing[];
  localizationsByLocale: Map<string, AppleResource>;
  localizationParent: LocalizationParent;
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
  localizationParent,
}: SaveLocalizationsOptions): Promise<void> {
  const localizationType = localizationParent.localizationType;

  for (const plannedListing of plannedListings) {
    const localization = localizationsByLocale.get(plannedListing.locale);
    const changedFields = listChangedFields(plannedListing, localization);

    if (changedFields.length == 0) {
      continue;
    }

    if (localization != null) {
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
