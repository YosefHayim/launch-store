import type { StoreChange } from '#src/store-sync/store-surface';
import { pickAttribute, type AppleResource } from '#src/apple/connection/documents';

/** The listing fields launch.config.ts declares for one locale of one resource. */
export interface PlannedLocaleListing {
  locale: string;
  plannedFields: Partial<Record<string, string>>;
}

export function listListingChanges(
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

export function listChangedFields(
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
