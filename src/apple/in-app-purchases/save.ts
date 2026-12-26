import { APPLE_API_V2, type AppleRequestClient } from '#src/apple/client';
import { pickCreatedResource } from '#src/apple/documents';
import type { InAppPurchaseUpsert } from '#src/apple/in-app-purchases/changes';
import { findChangedPricePointId } from '#src/apple/in-app-purchases/prices';
import type { LiveLocalization } from '#src/apple/in-app-purchases/live-state';
import type { InAppPurchaseLocalization } from '#src/apple/in-app-purchases/settings';

/** The local id that links the new price to its schedule inside one request. */
const NEW_PRICE_LOCAL_ID = '${basePrice}';

export async function saveInAppPurchase(
  client: AppleRequestClient,
  appId: string,
  productUpsert: InAppPurchaseUpsert,
): Promise<void> {
  const { liveProduct, plannedProduct } = productUpsert;
  const inAppPurchaseId = await getInAppPurchaseIdToEdit(client, appId, productUpsert);
  // Finds the price tier before other writes, so a price Apple does not offer stops early.
  const pricePointId = await findChangedPricePointId(client, inAppPurchaseId, productUpsert);

  const isExistingProduct = liveProduct != null;
  const isReferenceNameChanged = liveProduct?.referenceName != plannedProduct.referenceName;
  const isRenamed = isExistingProduct && isReferenceNameChanged;

  if (isRenamed) {
    await client.request('PATCH', `${APPLE_API_V2}/inAppPurchases/${inAppPurchaseId}`, {
      data: {
        type: 'inAppPurchases',
        id: inAppPurchaseId,
        attributes: { name: plannedProduct.referenceName },
      },
    });
  }

  for (const locale of productUpsert.changedLocales) {
    const plannedLocalization = plannedProduct.localizations[locale];

    if (plannedLocalization != null) {
      const liveLocalization = liveProduct?.localizationsByLocale.get(locale) ?? null;

      // biome-ignore lint/performance/noAwaitInLoops: one locale at a time, so a failure stops at a known locale.
      await saveLocalization({
        client,
        inAppPurchaseId,
        locale,
        liveLocalization,
        plannedLocalization,
      });
    }
  }

  if (pricePointId != null) {
    await setBasePrice({
      client,
      inAppPurchaseId,
      territory: plannedProduct.price.territory,
      pricePointId,
    });
  }
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/post-v2-inapppurchases */
async function getInAppPurchaseIdToEdit(
  client: AppleRequestClient,
  appId: string,
  productUpsert: InAppPurchaseUpsert,
): Promise<string> {
  const liveProduct = productUpsert.liveProduct;

  if (liveProduct != null) {
    return liveProduct.id;
  }

  const productDocument = await client.request('POST', `${APPLE_API_V2}/inAppPurchases`, {
    data: {
      type: 'inAppPurchases',
      attributes: {
        name: productUpsert.plannedProduct.referenceName,
        productId: productUpsert.productId,
        inAppPurchaseType: productUpsert.plannedProduct.type,
      },
      relationships: { app: { data: { type: 'apps', id: appId } } },
    },
  });

  return pickCreatedResource(productDocument).id;
}

interface SaveLocalizationOptions {
  client: AppleRequestClient;
  inAppPurchaseId: string;
  locale: string;
  liveLocalization: LiveLocalization | null;
  plannedLocalization: InAppPurchaseLocalization;
}

/**
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-inapppurchaselocalizations
 * @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-inapppurchaselocalizations-_id_
 */
async function saveLocalization({
  client,
  inAppPurchaseId,
  locale,
  liveLocalization,
  plannedLocalization,
}: SaveLocalizationOptions): Promise<void> {
  if (liveLocalization == null) {
    await client.request('POST', '/inAppPurchaseLocalizations', {
      data: {
        type: 'inAppPurchaseLocalizations',
        attributes: {
          locale,
          name: plannedLocalization.name,
          description: plannedLocalization.description,
        },
        relationships: {
          inAppPurchaseV2: { data: { type: 'inAppPurchases', id: inAppPurchaseId } },
        },
      },
    });

    return;
  }

  await client.request('PATCH', `/inAppPurchaseLocalizations/${liveLocalization.id}`, {
    data: {
      type: 'inAppPurchaseLocalizations',
      id: liveLocalization.id,
      attributes: { name: plannedLocalization.name, description: plannedLocalization.description },
    },
  });
}

interface SetBasePriceOptions {
  client: AppleRequestClient;
  inAppPurchaseId: string;
  territory: string;
  pricePointId: string;
}

/**
 * Sets the price from today in the base territory; Apple sets equal prices in the others.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-inapppurchasepriceschedules
 */
async function setBasePrice({
  client,
  inAppPurchaseId,
  territory,
  pricePointId,
}: SetBasePriceOptions): Promise<void> {
  const inAppPurchaseLink = { data: { type: 'inAppPurchases', id: inAppPurchaseId } };

  await client.request('POST', '/inAppPurchasePriceSchedules', {
    data: {
      type: 'inAppPurchasePriceSchedules',
      relationships: {
        inAppPurchase: inAppPurchaseLink,
        baseTerritory: { data: { type: 'territories', id: territory } },
        manualPrices: { data: [{ type: 'inAppPurchasePrices', id: NEW_PRICE_LOCAL_ID }] },
      },
    },
    included: [
      {
        type: 'inAppPurchasePrices',
        id: NEW_PRICE_LOCAL_ID,
        attributes: { startDate: null },
        relationships: {
          inAppPurchaseV2: inAppPurchaseLink,
          inAppPurchasePricePoint: { data: { type: 'inAppPurchasePricePoints', id: pricePointId } },
        },
      },
    ],
  });
}
