import { pickAttribute, type AppleResource } from '#src/apple/connection/documents';
import type { StoreChange } from '#src/store-sync/store-surface';
import type { LiveCustomProductPage } from '#src/apple/custom-product-pages/live-state';
import type { AppleCustomProductPage } from '#src/apple/custom-product-pages/settings';

interface ChangedPromotionalText {
  locale: string;
  promotionalText: string;
  liveLocalization: AppleResource | null;
}

/** The deep link and text changes, for the plan and in the shape the save sends. */
export interface PageVersionChanges {
  changes: StoreChange[];
  /** The deep link to set, or null when it stays as it is. */
  changedDeepLink: string | null;
  changedPromotionalTexts: ChangedPromotionalText[];
}

/** Whether the page shows on the App Store, as the text a plan shows, or null when it is not known. */
function pickLiveVisible(livePage: LiveCustomProductPage | null): string | null {
  const liveVisible = livePage?.page.attributes?.['visible'];

  if (typeof liveVisible != 'boolean') {
    return null;
  }

  return String(liveVisible);
}

export function listVisibleChanges(
  pageName: string,
  plannedPage: AppleCustomProductPage,
  livePage: LiveCustomProductPage | null,
): StoreChange[] {
  const plannedVisible = plannedPage.visible;

  // A field left out of the settings file keeps its store value.
  if (plannedVisible == null) {
    return [];
  }

  const planned = String(plannedVisible);
  const live = pickLiveVisible(livePage);

  if (planned == live) {
    return [];
  }

  return [{ field: `${pageName}.visible`, live, planned }];
}

/** The deep link and text changes, which all belong to the page version. */
export function findPageVersionChanges(
  pageName: string,
  plannedPage: AppleCustomProductPage,
  livePage: LiveCustomProductPage | null,
): PageVersionChanges {
  const changes: StoreChange[] = [];
  const changedPromotionalTexts: ChangedPromotionalText[] = [];
  const plannedDeepLink = plannedPage.deepLink;
  const liveDeepLink = pickAttribute(livePage?.version, 'deepLink');
  let changedDeepLink: string | null = null;

  if (plannedDeepLink != null && plannedDeepLink != liveDeepLink) {
    changes.push({ field: `${pageName}.deepLink`, live: liveDeepLink, planned: plannedDeepLink });
    changedDeepLink = plannedDeepLink;
  }

  for (const [locale, plannedLocalization] of Object.entries(plannedPage.localizations)) {
    const planned = plannedLocalization.promotionalText;
    const liveLocalization = livePage?.localizations.get(locale) ?? null;
    const live = pickAttribute(liveLocalization, 'promotionalText');

    if (planned != live) {
      changes.push({
        field: `${pageName}.localizations.${locale}.promotionalText`,
        live,
        planned,
      });
      changedPromotionalTexts.push({ locale, promotionalText: planned, liveLocalization });
    }
  }

  return { changes, changedDeepLink, changedPromotionalTexts };
}
