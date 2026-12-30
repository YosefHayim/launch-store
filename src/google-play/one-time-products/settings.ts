import type { androidpublisher_v3 } from '@googleapis/androidpublisher';
import {
  parsePlayListings,
  parsePlayPrice,
  type PlayProductListing,
  type PlayPrice,
} from '#src/google-play/catalog';
import { requireFields, requireKnownFields } from '#src/unknown-fields';

const ONE_TIME_PRODUCTS_LABEL = 'android.oneTimeProducts';

const PRODUCT_FIELDS = ['listings', 'price'] as const;

export type Money = androidpublisher_v3.Schema$Money;

export interface PlayOneTimeProduct {
  listings: Record<string, PlayProductListing>;
  price: PlayPrice;
}

/** One-time products per product ID. */
export type PlayOneTimeProducts = Record<string, PlayOneTimeProduct>;

export function parsePlayOneTimeProducts(candidate: unknown): PlayOneTimeProducts | undefined {
  if (candidate == null) {
    return undefined;
  }

  const productsById = requireFields(candidate, ONE_TIME_PRODUCTS_LABEL);
  const oneTimeProducts: PlayOneTimeProducts = {};

  for (const [productId, productCandidate] of Object.entries(productsById)) {
    oneTimeProducts[productId] = parseOneTimeProduct(
      productCandidate,
      `${ONE_TIME_PRODUCTS_LABEL}.${productId}`,
    );
  }

  return oneTimeProducts;
}

function parseOneTimeProduct(candidate: unknown, label: string): PlayOneTimeProduct {
  const productFields = requireKnownFields(candidate, PRODUCT_FIELDS, label);

  return {
    listings: parsePlayListings(productFields['listings'], `${label}.listings`),
    price: parsePlayPrice(productFields['price'], `${label}.price`),
  };
}
