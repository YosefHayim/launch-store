import { pickCreatedResource } from '#src/apple/connection/documents';
import type { AppleRequestClient } from '#src/apple/connection/client';
import type { EqualPricePoint } from '#src/apple/subscription-pricing';
import type { CustomOfferCode } from '#src/apple/subscriptions/settings';
import type { OfferCodeUpsert } from '#src/apple/offer-codes/changes';
import { listOfferPrices, type PlannedOfferCode } from '#src/apple/offer-codes/live-state';

export async function saveOfferCode(
  client: AppleRequestClient,
  subscriptionIds: Map<string, string>,
  offerCodeUpsert: OfferCodeUpsert,
): Promise<void> {
  const plannedOfferCode = offerCodeUpsert.plannedOfferCode;
  const liveOfferCodeId = offerCodeUpsert.liveOfferCodeId;
  const isNewOfferCode = liveOfferCodeId == null;
  let offerCodeId: string;

  if (isNewOfferCode) {
    const subscriptionId = subscriptionIds.get(plannedOfferCode.productId);

    if (subscriptionId == null) {
      throw new Error(
        `${plannedOfferCode.label}: App Store Connect has no subscription ${plannedOfferCode.productId}.`,
      );
    }

    const offerPrices =
      offerCodeUpsert.offerPrices ??
      (await listOfferPrices(client, subscriptionId, plannedOfferCode));

    offerCodeId = await createOfferCode({ client, subscriptionId, plannedOfferCode, offerPrices });
  } else {
    offerCodeId = liveOfferCodeId;
  }

  const plannedCustomCodes = plannedOfferCode.offerCode.customCodes ?? {};

  for (const customCode of offerCodeUpsert.newCustomCodes) {
    const plannedCustomCode = plannedCustomCodes[customCode];

    if (plannedCustomCode != null) {
      // biome-ignore lint/performance/noAwaitInLoops: one custom code at a time, so a failure stops at a known code.
      await createCustomCode({ client, offerCodeId, customCode, plannedCustomCode });
    }
  }
}

interface CreateOfferCodeOptions {
  client: AppleRequestClient;
  subscriptionId: string;
  plannedOfferCode: PlannedOfferCode;
  offerPrices: EqualPricePoint[];
}

/**
 * Creates the offer code with its price in every territory in one request. A free trial
 * names the territories only.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-subscriptionoffercodes
 */
async function createOfferCode({
  client,
  subscriptionId,
  plannedOfferCode,
  offerPrices,
}: CreateOfferCodeOptions): Promise<string> {
  const offerCode = plannedOfferCode.offerCode;
  const isPaidOffer = offerCode.mode != 'FREE_TRIAL';
  const newOfferPrices = offerPrices.map(function createNewOfferPrice(offerPrice) {
    const relationships: Record<string, unknown> = {
      territory: { data: { type: 'territories', id: offerPrice.territory } },
    };

    if (isPaidOffer) {
      relationships['subscriptionPricePoint'] = {
        data: { type: 'subscriptionPricePoints', id: offerPrice.pricePointId },
      };
    }

    // A local id that links the inline price to the offer code in the same request.
    return {
      type: 'subscriptionOfferCodePrices',
      id: `\${offerCodePrice-${offerPrice.territory}}`,
      relationships,
    };
  });
  const priceLinks = newOfferPrices.map(function pickPriceLink(newOfferPrice) {
    return { type: newOfferPrice.type, id: newOfferPrice.id };
  });
  const offerCodeDocument = await client.request('POST', '/subscriptionOfferCodes', {
    data: {
      type: 'subscriptionOfferCodes',
      attributes: {
        name: plannedOfferCode.offerName,
        customerEligibilities: offerCode.customerEligibilities,
        offerEligibility: offerCode.offerEligibility,
        offerMode: offerCode.mode,
        duration: offerCode.duration,
        numberOfPeriods: offerCode.periods,
      },
      relationships: {
        subscription: { data: { type: 'subscriptions', id: subscriptionId } },
        prices: { data: priceLinks },
      },
    },
    included: newOfferPrices,
  });

  return pickCreatedResource(offerCodeDocument).id;
}

interface CreateCustomCodeOptions {
  client: AppleRequestClient;
  offerCodeId: string;
  customCode: string;
  plannedCustomCode: CustomOfferCode;
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-subscriptionoffercodecustomcodes */
async function createCustomCode({
  client,
  offerCodeId,
  customCode,
  plannedCustomCode,
}: CreateCustomCodeOptions): Promise<void> {
  const attributes: Record<string, unknown> = {
    customCode,
    numberOfCodes: plannedCustomCode.count,
  };

  if (plannedCustomCode.expires != null) {
    attributes['expirationDate'] = plannedCustomCode.expires;
  }

  await client.request('POST', '/subscriptionOfferCodeCustomCodes', {
    data: {
      type: 'subscriptionOfferCodeCustomCodes',
      attributes,
      relationships: {
        offerCode: { data: { type: 'subscriptionOfferCodes', id: offerCodeId } },
      },
    },
  });
}
