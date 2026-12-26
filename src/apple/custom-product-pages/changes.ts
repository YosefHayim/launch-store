import { pickAttribute } from '#src/apple/documents';
import type { StoreChange } from '#src/store-sync/store-surface';
import type { LiveCustomProductPage } from '#src/apple/custom-product-pages/live-state';
import type { AppleCustomProductPage } from '#src/apple/custom-product-pages/settings';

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
export function listVersionChanges(
  pageName: string,
  plannedPage: AppleCustomProductPage,
  livePage: LiveCustomProductPage | null,
): StoreChange[] {
  const changes: StoreChange[] = [];
  const plannedDeepLink = plannedPage.deepLink ?? null;
  const liveDeepLink = pickAttribute(livePage?.version, 'deepLink');
  const isDeepLinkChanged = plannedDeepLink != null && plannedDeepLink != liveDeepLink;

  if (isDeepLinkChanged) {
    changes.push({ field: `${pageName}.deepLink`, live: liveDeepLink, planned: plannedDeepLink });
  }

  for (const [locale, plannedLocalization] of Object.entries(plannedPage.localizations)) {
    const planned = plannedLocalization.promotionalText;
    const live = pickAttribute(livePage?.localizations.get(locale), 'promotionalText');

    if (planned != live) {
      changes.push({
        field: `${pageName}.localizations.${locale}.promotionalText`,
        live,
        planned,
      });
    }
  }

  return changes;
}
