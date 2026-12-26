import type { androidpublisher_v3 } from '@googleapis/androidpublisher';
import { listEveryPage, PLAY_PAGE_SIZE } from '#src/google-play/catalog';
import { createAndroidPublisher } from '#src/google-play/client';
import type { Money } from '#src/google-play/one-time-products/settings';

/** The purchase option launch creates for a new product. */
export const NEW_BUY_OPTION_ID = 'buy';

export type OneTimeProduct = androidpublisher_v3.Schema$OneTimeProduct;

export type PurchaseOption = androidpublisher_v3.Schema$OneTimeProductPurchaseOption;

export type ConvertedPrices = androidpublisher_v3.Schema$ConvertRegionPricesResponse;

export interface PlayOneTimeProductsClient {
  monetization: {
    onetimeproducts: {
      /** @see https://developers.google.com/android-publisher/api-ref/rest/v3/monetization.onetimeproducts/list */
      list(productsPage: {
        packageName: string;
        pageSize: number;
        pageToken: string | undefined;
      }): Promise<{ data: androidpublisher_v3.Schema$ListOneTimeProductsResponse }>;

      /** @see https://developers.google.com/android-publisher/api-ref/rest/v3/monetization.onetimeproducts/patch */
      patch(productUpsert: {
        packageName: string;
        productId: string;
        allowMissing: boolean;
        'regionsVersion.version': string;
        updateMask: string;
        requestBody: OneTimeProduct;
      }): Promise<unknown>;

      purchaseOptions: {
        /** @see https://developers.google.com/android-publisher/api-ref/rest/v3/monetization.onetimeproducts.purchaseOptions/batchUpdateStates */
        batchUpdateStates(optionActivations: {
          packageName: string;
          productId: string;
          requestBody: androidpublisher_v3.Schema$BatchUpdatePurchaseOptionStatesRequest;
        }): Promise<unknown>;
      };
    };

    /** @see https://developers.google.com/android-publisher/api-ref/rest/v3/monetization/convertRegionPrices */
    convertRegionPrices(priceConversion: {
      packageName: string;
      requestBody: { price: Money };
    }): Promise<{ data: ConvertedPrices }>;
  };
}

export function createPlayOneTimeProductsClient(
  serviceAccountKey: string,
): PlayOneTimeProductsClient {
  const client = createAndroidPublisher(serviceAccountKey);

  // Adapt overloaded SDK methods to the one call shape this CLI uses.
  return {
    monetization: {
      onetimeproducts: {
        async list(productsPage) {
          const productsRequest: androidpublisher_v3.Params$Resource$Monetization$Onetimeproducts$List =
            { packageName: productsPage.packageName, pageSize: productsPage.pageSize };
          const pageToken = productsPage.pageToken;

          if (pageToken != null) {
            productsRequest.pageToken = pageToken;
          }

          const productsReply = await client.monetization.onetimeproducts.list(productsRequest);

          return { data: productsReply.data };
        },
        async patch(productUpsert) {
          await client.monetization.onetimeproducts.patch(productUpsert);
        },
        purchaseOptions: {
          async batchUpdateStates(optionActivations) {
            await client.monetization.onetimeproducts.purchaseOptions.batchUpdateStates(
              optionActivations,
            );
          },
        },
      },
      async convertRegionPrices(priceConversion) {
        const conversionReply = await client.monetization.convertRegionPrices(priceConversion);

        return { data: conversionReply.data };
      },
    },
  };
}

export async function listLiveProducts(
  client: PlayOneTimeProductsClient,
  packageName: string,
): Promise<Map<string, OneTimeProduct>> {
  const liveProductsById = new Map<string, OneTimeProduct>();

  await listEveryPage(async function listProductsPage(pageToken) {
    const productsPage = await client.monetization.onetimeproducts.list({
      packageName,
      pageSize: PLAY_PAGE_SIZE,
      pageToken,
    });

    for (const liveProduct of productsPage.data.oneTimeProducts ?? []) {
      const productId = liveProduct.productId;

      if (productId != null) {
        liveProductsById.set(productId, liveProduct);
      }
    }

    return productsPage.data.nextPageToken;
  });

  return liveProductsById;
}

export function findBuyOption(purchaseOptions: PurchaseOption[]): PurchaseOption | null {
  const buyOption = purchaseOptions.find(function isBuyOption(purchaseOption) {
    return purchaseOption.buyOption != null;
  });

  return buyOption ?? null;
}
