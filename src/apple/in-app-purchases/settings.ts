import { parseApplePrice, type ApplePrice } from '#src/apple/prices';
import {
  requireChoice,
  requireFields,
  requireKnownFields,
  requireString,
  requireStringFields,
} from '#src/unknown-fields';

export const IN_APP_PURCHASES_LABEL = 'ios.inAppPurchases';

const PRODUCT_FIELDS = ['type', 'referenceName', 'localizations', 'price'] as const;

const LOCALIZATION_FIELDS = ['name', 'description'] as const;

const IN_APP_PURCHASE_TYPES = [
  'CONSUMABLE',
  'NON_CONSUMABLE',
  'NON_RENEWING_SUBSCRIPTION',
] as const;

/** @see https://developer.apple.com/documentation/appstoreconnectapi/inapppurchasetype */
export type InAppPurchaseType = (typeof IN_APP_PURCHASE_TYPES)[number];

/** The name and description buyers see in one locale. */
export interface InAppPurchaseLocalization {
  name: string;
  description: string;
}

/** One in-app purchase as launch.config.ts declares it. */
export interface AppleInAppPurchase {
  type: InAppPurchaseType;
  referenceName: string;
  localizations: Record<string, InAppPurchaseLocalization>;
  price: ApplePrice;
}

/** In-app purchases per product ID. */
export type AppleInAppPurchases = Record<string, AppleInAppPurchase>;

export function parseAppleInAppPurchases(candidate: unknown): AppleInAppPurchases | undefined {
  if (candidate == null) {
    return undefined;
  }

  const productsById = requireFields(candidate, IN_APP_PURCHASES_LABEL);
  const inAppPurchases: AppleInAppPurchases = {};

  for (const [productId, productCandidate] of Object.entries(productsById)) {
    inAppPurchases[productId] = parseInAppPurchase(
      productCandidate,
      `${IN_APP_PURCHASES_LABEL}.${productId}`,
    );
  }

  return inAppPurchases;
}

function parseInAppPurchase(candidate: unknown, label: string): AppleInAppPurchase {
  const productFields = requireKnownFields(candidate, PRODUCT_FIELDS, label);
  const type = requireChoice(productFields['type'], IN_APP_PURCHASE_TYPES, `${label}.type`);
  const referenceName = requireString(productFields, 'referenceName', `${label}.referenceName`);
  const localizationsLabel = `${label}.localizations`;
  const localizationsByLocale = requireFields(productFields['localizations'], localizationsLabel);
  const localizations: Record<string, InAppPurchaseLocalization> = {};

  for (const [locale, localizationCandidate] of Object.entries(localizationsByLocale)) {
    const localizationLabel = `${localizationsLabel}.${locale}`;
    const localizationFields = requireStringFields(
      localizationCandidate,
      LOCALIZATION_FIELDS,
      localizationLabel,
    );

    localizations[locale] = {
      name: requireString(localizationFields, 'name', `${localizationLabel}.name`),
      description: requireString(
        localizationFields,
        'description',
        `${localizationLabel}.description`,
      ),
    };
  }

  const price = parseApplePrice(productFields['price'], `${label}.price`);

  return { type, referenceName, localizations, price };
}
