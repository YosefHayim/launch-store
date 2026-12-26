// App Store in-app purchases that launch keeps in line with launch.config.ts: per
// product ID, the type, reference name, localizations, and one base price. Launch
// creates a missing product, updates its name and localizations, and sets its price
// schedule from the base territory. It never deletes a product or a localization.

import { findApp } from '#src/apple/apps';
import type { LaunchSettings } from '#src/settings/launch-settings';
import type { StoreAccess, StoreSurface, SurfacePlan } from '#src/store-sync/store-surface';
import { listLiveProducts, getLiveInAppPurchase } from '#src/apple/in-app-purchases/live-state';
import { listProductChanges } from '#src/apple/in-app-purchases/changes';
import { saveInAppPurchase } from '#src/apple/in-app-purchases/save';

export const appleInAppPurchasesSurface: StoreSurface = {
  name: 'in-app purchases',
  store: 'apple',
  planChanges: planAppleInAppPurchases,
};

async function planAppleInAppPurchases(
  settings: LaunchSettings,
  storeAccess: StoreAccess,
): Promise<SurfacePlan | null> {
  const iosApp = settings.ios;

  if (iosApp == null) {
    return null;
  }

  const plannedProducts = iosApp.inAppPurchases;

  if (plannedProducts == null) {
    return null;
  }

  const client = await storeAccess.getAppleClient();
  const appleApp = await findApp(client, iosApp.bundleId);
  const productIds = Object.keys(plannedProducts);
  const liveProductsByProductId = await listLiveProducts(client, appleApp.id, productIds);
  const productUpserts = await Promise.all(
    Object.entries(plannedProducts).map(async function findProductUpsert([
      productId,
      plannedProduct,
    ]) {
      const liveProduct = await getLiveInAppPurchase({
        client,
        liveSummary: liveProductsByProductId.get(productId),
        productId,
        plannedProduct,
      });

      return listProductChanges(productId, liveProduct, plannedProduct);
    }),
  );
  const changedProducts = productUpserts.filter(function isChangedProduct(productUpsert) {
    return productUpsert.changes.length > 0;
  });
  const changes = changedProducts.flatMap(function pickChanges(productUpsert) {
    return productUpsert.changes;
  });

  async function applyChanges(): Promise<void> {
    for (const productUpsert of changedProducts) {
      // biome-ignore lint/performance/noAwaitInLoops: one product at a time, so a failure stops at a known product.
      await saveInAppPurchase(client, appleApp.id, productUpsert);
    }
  }

  return {
    surface: appleInAppPurchasesSurface.name,
    store: appleInAppPurchasesSurface.store,
    changes,
    manualBlockers: [],
    applyChanges,
  };
}
