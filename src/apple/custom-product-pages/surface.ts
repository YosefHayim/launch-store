// Custom product pages that launch keeps in line with ios.customProductPages in launch.config.ts.
// Each page is keyed by its name. launch creates a missing page with its first version and
// sets its deep link and promotional text per locale. It changes the deep link and text only
// while the page has a version that is being prepared or was rejected, because Apple locks a
// version once it is sent for review. launch never deletes a page or a locale, and page
// screenshots, previews, and the review submission stay in App Store Connect.

import { findApp } from '#src/apple/apps';
import { pickAttribute } from '#src/apple/connection/documents';
import type { ManualBlocker } from '#src/manual-blocker';
import type { LaunchSettings } from '#src/settings/launch-settings';
import {
  joinChangedFields,
  type StoreAccess,
  type StoreChange,
  type StoreSurface,
  type SurfacePlan,
} from '#src/store-sync/store-surface';
import {
  listCustomProductPages,
  type LiveCustomProductPage,
  getLiveCustomProductPage,
  EDITABLE_PAGE_STATES,
} from '#src/apple/custom-product-pages/live-state';
import {
  type CustomProductPageWrite,
  saveCustomProductPage,
} from '#src/apple/custom-product-pages/save';
import {
  findPageVersionChanges,
  listVisibleChanges,
} from '#src/apple/custom-product-pages/changes';

export const appleCustomProductPagesSurface: StoreSurface = {
  name: 'custom product pages',
  store: 'apple',
  planChanges: planAppleCustomProductPages,
};

async function planAppleCustomProductPages(
  settings: LaunchSettings,
  storeAccess: StoreAccess,
): Promise<SurfacePlan | null> {
  const iosApp = settings.ios;
  const plannedPages = iosApp?.customProductPages;
  const hasNoPlannedPages = iosApp == null || plannedPages == null;

  if (hasNoPlannedPages) {
    return null;
  }

  const client = await storeAccess.getAppleClient();
  const app = await findApp(client, iosApp.bundleId);
  const livePageResources = await listCustomProductPages(client, app.id);
  const changes: StoreChange[] = [];
  const manualBlockers: ManualBlocker[] = [];
  const pageWrites: CustomProductPageWrite[] = [];

  for (const [pageName, plannedPage] of Object.entries(plannedPages)) {
    const livePageResource = livePageResources.get(pageName) ?? null;
    let livePage: LiveCustomProductPage | null = null;
    const hasLivePage = livePageResource != null;

    if (hasLivePage) {
      // biome-ignore lint/performance/noAwaitInLoops: one page at a time keeps a failure easy to trace.
      livePage = await getLiveCustomProductPage(client, livePageResource);
    }

    const visibleChanges = listVisibleChanges(pageName, plannedPage, livePage);
    const versionChanges = findPageVersionChanges(pageName, plannedPage, livePage);
    const pageChanges = [...visibleChanges, ...versionChanges.changes];

    if (pageChanges.length == 0) {
      continue;
    }

    const liveVersionStatus = pickAttribute(livePage?.version, 'state');
    const isLockedVersion =
      hasLivePage &&
      versionChanges.changes.length > 0 &&
      !EDITABLE_PAGE_STATES.some(function isLiveVersionState(editableStatus) {
        return editableStatus == liveVersionStatus;
      });

    if (isLockedVersion) {
      const changedFields = joinChangedFields(pageChanges);

      manualBlockers.push({
        code: 'APPLE_PRODUCT_PAGE_LOCKED',
        store: 'apple',
        label: `The custom product page "${pageName}" is locked`,
        detail: `It has no version that can change; its latest version is ${String(liveVersionStatus)}. Create a new version in App Store Connect, then run launch sync again. Not sent: ${changedFields}.`,
        url: 'https://appstoreconnect.apple.com/apps',
        source:
          'https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-appcustomproductpageversions-_id_',
        leavesOut: 'item',
      });

      continue;
    }

    changes.push(...pageChanges);
    pageWrites.push({
      pageName,
      plannedPage,
      livePage,
      isVisibleChanged: visibleChanges.length > 0,
      versionChanges,
    });
  }

  async function applyChanges(): Promise<void> {
    for (const pageWrite of pageWrites) {
      // biome-ignore lint/performance/noAwaitInLoops: one page at a time keeps a failure easy to trace.
      await saveCustomProductPage(client, app.id, pageWrite);
    }
  }

  return {
    surface: appleCustomProductPagesSurface.name,
    store: appleCustomProductPagesSurface.store,
    changes,
    manualBlockers,
    applyChanges,
  };
}
