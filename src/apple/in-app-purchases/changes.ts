import { pickAttribute } from '#src/apple/connection/documents';
import { priceRules } from '#src/apple/price-rules';
import type { StoreChange } from '#src/store-sync/store-surface';
import type { LiveInAppPurchase } from '#src/apple/in-app-purchases/live-state';
import type { AppleInAppPurchase } from '#src/apple/in-app-purchases/settings';

/** What one product needs: liveProduct is null when App Store Connect does not have it yet. */
export interface InAppPurchaseUpsert {
  productId: string;
  liveProduct: LiveInAppPurchase | null;
  plannedProduct: AppleInAppPurchase;
  changes: StoreChange[];
  changedLocales: string[];
}

export function listProductChanges(
  productId: string,
  liveProduct: LiveInAppPurchase | null,
  plannedProduct: AppleInAppPurchase,
): InAppPurchaseUpsert {
  const changes: StoreChange[] = [];
  const changedLocales: string[] = [];

  if (liveProduct == null) {
    changes.push({ field: `${productId}.type`, live: null, planned: plannedProduct.type });
  }

  const liveReferenceName = liveProduct?.referenceName ?? null;

  if (liveReferenceName != plannedProduct.referenceName) {
    changes.push({
      field: `${productId}.referenceName`,
      live: liveReferenceName,
      planned: plannedProduct.referenceName,
    });
  }

  for (const [locale, plannedLocalization] of Object.entries(plannedProduct.localizations)) {
    const liveLocalization = liveProduct?.localizationsByLocale.get(locale);
    const liveName = pickAttribute(liveLocalization, 'name');
    const liveDescription = pickAttribute(liveLocalization, 'description');
    const isNameChanged = liveName != plannedLocalization.name;
    const isDescriptionChanged = liveDescription != plannedLocalization.description;

    if (isNameChanged) {
      changes.push({
        field: `${productId}.${locale}.name`,
        live: liveName,
        planned: plannedLocalization.name,
      });
    }

    if (isDescriptionChanged) {
      changes.push({
        field: `${productId}.${locale}.description`,
        live: liveDescription,
        planned: plannedLocalization.description,
      });
    }

    const isLocalizationChanged = isNameChanged || isDescriptionChanged;

    if (isLocalizationChanged) {
      changedLocales.push(locale);
    }
  }

  const livePrice = liveProduct?.livePrice ?? null;
  const priceChange = priceRules.findChange(livePrice, plannedProduct.price);

  if (priceChange != null) {
    changes.push({ field: `${productId}.price`, ...priceChange });
  }

  return { productId, liveProduct, plannedProduct, changes, changedLocales };
}
