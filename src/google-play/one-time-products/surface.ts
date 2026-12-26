// Google Play one-time products that launch keeps in line with launch.config.ts: per
// product ID, the listing per language and one price. Launch creates a missing product,
// updates its listings, and sets the price of its buy option in every region. It never
// deletes a product or a purchase option.

import type { LaunchSettings } from '#src/settings/launch-settings';
import type { StoreAccess, StoreSurface, SurfacePlan } from '#src/store-sync/store-surface';
import { listLiveProducts } from '#src/google-play/one-time-products/live-state';
import { createProductUpsert } from '#src/google-play/one-time-products/changes';
import { saveProduct } from '#src/google-play/one-time-products/save';

export const playOneTimeProductsSurface: StoreSurface = {
  name: 'one-time products',
  store: 'google',
  planChanges: planPlayOneTimeProducts,
};

async function planPlayOneTimeProducts(
  settings: LaunchSettings,
  storeAccess: StoreAccess,
): Promise<SurfacePlan | null> {
  const androidApp = settings.android;

  if (androidApp == null) {
    return null;
  }

  const plannedProducts = androidApp.oneTimeProducts;

  if (plannedProducts == null) {
    return null;
  }

  const packageName = androidApp.packageName;
  const client = await storeAccess.getPlayOneTimeProductsClient(packageName);
  const liveProductsById = await listLiveProducts(client, packageName);
  const productUpserts = Object.entries(plannedProducts).map(function findProductUpsert([
    productId,
    plannedProduct,
  ]) {
    const liveProduct = liveProductsById.get(productId) ?? null;

    return createProductUpsert(productId, liveProduct, plannedProduct);
  });
  const changedProducts = productUpserts.filter(function isProductChanged(productUpsert) {
    return productUpsert.changes.length > 0;
  });

  async function applyChanges(): Promise<void> {
    for (const productUpsert of changedProducts) {
      // biome-ignore lint/performance/noAwaitInLoops: one product at a time, so a failure stops at a known product.
      await saveProduct(client, packageName, productUpsert);
    }
  }

  return {
    surface: playOneTimeProductsSurface.name,
    store: playOneTimeProductsSurface.store,
    changes: changedProducts.flatMap(function pickChanges(productUpsert) {
      return productUpsert.changes;
    }),
    manualBlockers: [],
    applyChanges,
  };
}
