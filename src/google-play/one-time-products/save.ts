import {
  createMoney,
  listConvertedRegionPrices,
  mergeListings,
  requireOtherRegionsPrice,
  requireRegionsVersion,
} from '#src/google-play/catalog';
import {
  type PlayOneTimeProductsClient,
  type OneTimeProduct,
  type PurchaseOption,
  type ConvertedPrices,
  findBuyOption,
  NEW_BUY_OPTION_ID,
} from '#src/google-play/one-time-products/live-state';
import type { ProductUpsert } from '#src/google-play/one-time-products/changes';

export async function saveProduct(
  client: PlayOneTimeProductsClient,
  packageName: string,
  productUpsert: ProductUpsert,
): Promise<void> {
  const { productId, liveProduct, plannedProduct } = productUpsert;
  const purchaseOptionPricing = await findPurchaseOptionPricing(client, packageName, productUpsert);
  const productToSave: OneTimeProduct = {
    packageName,
    productId,
    listings: mergeListings(liveProduct?.listings ?? [], plannedProduct.listings),
    purchaseOptions: purchaseOptionPricing.purchaseOptionList,
  };

  await client.monetization.onetimeproducts.patch({
    packageName,
    productId,
    allowMissing: true,
    'regionsVersion.version': purchaseOptionPricing.regionsVersion,
    updateMask: 'listings,purchaseOptions',
    requestBody: productToSave,
  });

  const liveBuyOption = findBuyOption(liveProduct?.purchaseOptions ?? []);
  const isNotOnSaleYet = liveBuyOption == null || liveBuyOption.state == 'DRAFT';

  if (isNotOnSaleYet) {
    await activateBuyOption(client, {
      packageName,
      productId,
      purchaseOptionId: liveBuyOption?.purchaseOptionId ?? NEW_BUY_OPTION_ID,
    });
  }
}

/** The purchase options to save and the regions version their prices belong to. */
interface PurchaseOptionPricing {
  purchaseOptionList: PurchaseOption[];
  regionsVersion: string;
}

/** Converts the planned price for every region when it changed; otherwise keeps the live prices. */
async function findPurchaseOptionPricing(
  client: PlayOneTimeProductsClient,
  packageName: string,
  productUpsert: ProductUpsert,
): Promise<PurchaseOptionPricing> {
  const { productId, liveProduct, plannedProduct } = productUpsert;
  const livePurchaseOptionList = liveProduct?.purchaseOptions ?? [];

  if (!productUpsert.isPriceChanged) {
    return {
      purchaseOptionList: livePurchaseOptionList,
      regionsVersion: requireRegionsVersion(
        liveProduct?.regionsVersion?.version,
        `one-time product ${productId}`,
      ),
    };
  }

  const priceConversion = await client.monetization.convertRegionPrices({
    packageName,
    requestBody: { price: createMoney(plannedProduct.price, productId) },
  });

  return {
    purchaseOptionList: setBuyOptionPrice(livePurchaseOptionList, priceConversion.data, productId),
    regionsVersion: requireRegionsVersion(
      priceConversion.data.regionVersion?.version,
      `one-time product ${productId}`,
    ),
  };
}

/** Prices the buy option in every region Play offers, adding the option when it is missing. */
function setBuyOptionPrice(
  livePurchaseOptionList: PurchaseOption[],
  convertedPrices: ConvertedPrices,
  productId: string,
): PurchaseOption[] {
  const convertedRegionalPrices = listConvertedRegionPrices(convertedPrices).map(
    function makeRegionAvailable(convertedRegionPrice) {
      return { ...convertedRegionPrice, availability: 'AVAILABLE' };
    },
  );
  const otherRegionsPrice = requireOtherRegionsPrice(
    convertedPrices,
    `one-time product ${productId}`,
  );
  const newRegionsPricing = { ...otherRegionsPrice, availability: 'AVAILABLE' };
  const liveBuyOption = findBuyOption(livePurchaseOptionList);

  if (liveBuyOption == null) {
    const newBuyOption = {
      purchaseOptionId: NEW_BUY_OPTION_ID,
      buyOption: { legacyCompatible: true },
      regionalPricingAndAvailabilityConfigs: convertedRegionalPrices,
      newRegionsConfig: newRegionsPricing,
    };

    return [...livePurchaseOptionList, newBuyOption];
  }

  return livePurchaseOptionList.map(function setPriceOnBuyOption(purchaseOption) {
    if (purchaseOption != liveBuyOption) {
      return purchaseOption;
    }

    return {
      ...purchaseOption,
      regionalPricingAndAvailabilityConfigs: convertedRegionalPrices,
      newRegionsConfig: newRegionsPricing,
    };
  });
}

/** A new purchase option starts as a draft; activating it puts it on sale. */
async function activateBuyOption(
  client: PlayOneTimeProductsClient,
  buyOption: { packageName: string; productId: string; purchaseOptionId: string },
): Promise<void> {
  await client.monetization.onetimeproducts.purchaseOptions.batchUpdateStates({
    packageName: buyOption.packageName,
    productId: buyOption.productId,
    requestBody: { requests: [{ activatePurchaseOptionRequest: buyOption }] },
  });
}
