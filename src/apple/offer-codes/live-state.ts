import {
  findIncludedCustomerPrice,
  listDocumentResources,
  pickAttribute,
  pickListedAttribute,
} from '#src/apple/documents';
import {
  type AppleRequestClient,
  listAllApplePages,
  listAllAppleResources,
} from '#src/apple/client';
import type { ApplePrice } from '#src/apple/prices';
import { createOfferTermsLabel } from '#src/apple/subscriptions/changes';
import {
  findPricePointId,
  listEqualPricePoints,
  type EqualPricePoint,
} from '#src/apple/subscriptions/prices';
import type { CustomOfferCode, SubscriptionOfferCode } from '#src/apple/subscriptions/settings';
import { pickFields } from '#src/unknown-fields';

/** The group, subscription, offer code and custom code lists allow at most 200 per page. */
const LIST_PAGE_SIZE = 200;

/** One offer code of launch.config.ts, with the subscription it belongs to. */
export interface PlannedOfferCode {
  productId: string;
  offerName: string;
  label: string;
  basePrice: ApplePrice;
  offerCode: SubscriptionOfferCode;
}

/** The terms and buyers of an offer code as App Store Connect has them. */
export interface LiveOfferCode {
  id: string;
  label: string;
}

/**
 * Subscription ids per product id, across every group of the app.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-subscriptiongroups
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-subscriptiongroups-_id_-subscriptions
 */
export async function listLiveSubscriptionIds(
  client: AppleRequestClient,
  appId: string,
): Promise<Map<string, string>> {
  const liveGroups = await listAllAppleResources(
    client,
    `/apps/${appId}/subscriptionGroups?fields[subscriptionGroups]=referenceName&limit=${LIST_PAGE_SIZE}`,
  );
  const subscriptionsPerGroup = await Promise.all(
    liveGroups.map(function listGroupSubscriptions(liveGroup) {
      return listAllAppleResources(
        client,
        `/subscriptionGroups/${liveGroup.id}/subscriptions?fields[subscriptions]=productId&limit=${LIST_PAGE_SIZE}`,
      );
    }),
  );
  const subscriptionIds = new Map<string, string>();

  for (const liveSubscription of subscriptionsPerGroup.flat()) {
    const productId = pickAttribute(liveSubscription, 'productId');

    if (productId != null) {
      subscriptionIds.set(productId, liveSubscription.id);
    }
  }

  return subscriptionIds;
}

/**
 * Live offer codes per name, each with its terms read from the base territory.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-subscriptions-_id_-offercodes
 */
export async function listLiveOfferCodes(
  client: AppleRequestClient,
  subscriptionId: string,
  basePrice: ApplePrice,
): Promise<Map<string, LiveOfferCode>> {
  const offerCodesPages = await listAllApplePages(
    client,
    `/subscriptions/${subscriptionId}/offerCodes?fields[subscriptionOfferCodes]=name,customerEligibilities,offerEligibility,offerMode,duration,numberOfPeriods&limit=${LIST_PAGE_SIZE}`,
  );
  const listedOfferCodes = offerCodesPages.flatMap(listDocumentResources);
  const liveOfferCodes = await Promise.all(
    listedOfferCodes.map(async function getLiveOfferCode(offerCodeFields) {
      const offerCodeId = String(offerCodeFields['id']);
      const offerMode = pickListedAttribute(offerCodeFields, 'offerMode');
      let amount: string | null = null;

      if (offerMode != 'FREE_TRIAL') {
        amount = await getLiveOfferAmount(client, offerCodeId, basePrice.territory);
      }

      const attributes = pickFields(offerCodeFields['attributes']);
      const periods = attributes?.['numberOfPeriods'];
      let periodCount: number | null = null;

      if (typeof periods == 'number') {
        periodCount = periods;
      }

      const termsLabel = createOfferTermsLabel({
        mode: offerMode,
        duration: pickListedAttribute(offerCodeFields, 'duration'),
        periods: periodCount,
        amount,
      });
      const offerCodeLabel = createOfferCodeLabel(
        listEligibilities(attributes?.['customerEligibilities']),
        pickListedAttribute(offerCodeFields, 'offerEligibility'),
        termsLabel,
      );

      return {
        name: pickListedAttribute(offerCodeFields, 'name'),
        liveOfferCode: { id: offerCodeId, label: offerCodeLabel },
      };
    }),
  );
  const liveOfferCodesByName = new Map<string, LiveOfferCode>();

  for (const { name, liveOfferCode } of liveOfferCodes) {
    if (name != null) {
      liveOfferCodesByName.set(name, liveOfferCode);
    }
  }

  return liveOfferCodesByName;
}

function listEligibilities(candidate: unknown): string[] {
  if (!Array.isArray(candidate)) {
    return [];
  }

  return candidate.map(String);
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-subscriptionoffercodes-_id_-prices */
async function getLiveOfferAmount(
  client: AppleRequestClient,
  offerCodeId: string,
  territory: string,
): Promise<string | null> {
  const pricesDocument = await client.request(
    'GET',
    `/subscriptionOfferCodes/${offerCodeId}/prices?filter[territory]=${encodeURIComponent(territory)}&include=subscriptionPricePoint&fields[subscriptionOfferCodePrices]=subscriptionPricePoint&fields[subscriptionPricePoints]=customerPrice&limit=1`,
  );
  const [livePrice] = listDocumentResources(pricesDocument);

  if (livePrice == null) {
    return null;
  }

  return findIncludedCustomerPrice({
    document: pricesDocument,
    priceResource: livePrice,
    relationshipName: 'subscriptionPricePoint',
    pricePointType: 'subscriptionPricePoints',
  });
}

/** Live custom codes, each as one label such as "500 codes until 2027-01-31". */
export async function listLiveCustomCodes(
  client: AppleRequestClient,
  offerCodeId: string,
): Promise<[string, string][]> {
  const customCodesPages = await listAllApplePages(
    client,
    `/subscriptionOfferCodes/${offerCodeId}/customCodes?fields[subscriptionOfferCodeCustomCodes]=customCode,numberOfCodes,expirationDate&limit=${LIST_PAGE_SIZE}`,
  );
  const liveCustomCodes: [string, string][] = [];

  for (const customCodeFields of customCodesPages.flatMap(listDocumentResources)) {
    const customCode = pickListedAttribute(customCodeFields, 'customCode');
    const attributes = pickFields(customCodeFields['attributes']);

    if (customCode != null) {
      liveCustomCodes.push([
        customCode,
        createCustomCodeLabel({
          count: Number(attributes?.['numberOfCodes']),
          expires: pickListedAttribute(customCodeFields, 'expirationDate'),
        }),
      ]);
    }
  }

  return liveCustomCodes;
}

/**
 * The price point of every territory for a new offer code. A free trial has no price, so
 * its territories come from the base price.
 */
export async function listOfferPrices(
  client: AppleRequestClient,
  subscriptionId: string,
  plannedOfferCode: PlannedOfferCode,
): Promise<EqualPricePoint[]> {
  const territory = plannedOfferCode.basePrice.territory;
  let offerAmount = plannedOfferCode.basePrice.amount;
  const plannedOfferAmount = plannedOfferCode.offerCode.amount;

  if (plannedOfferAmount != null) {
    offerAmount = plannedOfferAmount;
  }

  const pricePointId = await findPricePointId({
    client,
    subscriptionId,
    label: plannedOfferCode.label,
    plannedPrice: { territory, amount: offerAmount },
  });

  return listEqualPricePoints(client, territory, pricePointId);
}

/** Who may redeem an offer code and its terms as one line, such as "EXPIRED STACK_WITH_INTRO_OFFERS FREE_TRIAL ONE_MONTH x1". */
export function createOfferCodeLabel(
  customerEligibilities: readonly string[],
  offerEligibility: string | null,
  termsLabel: string,
): string {
  const sortedEligibilities = [...customerEligibilities].sort().join(',');

  return `${sortedEligibilities} ${offerEligibility} ${termsLabel}`;
}

export function createCustomCodeLabel(customCode: CustomOfferCode): string {
  const countLabel = `${customCode.count} codes`;

  if (customCode.expires == null) {
    return countLabel;
  }

  return `${countLabel} until ${customCode.expires}`;
}
