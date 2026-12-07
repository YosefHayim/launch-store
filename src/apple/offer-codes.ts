// Subscription offer codes that launch keeps in line with launch.config.ts: per
// subscription, each offer code by name with its terms and the custom codes buyers type
// to redeem it. Launch creates what is missing. It never deletes anything, and it never
// edits an offer code or a custom code, because Apple only lets you turn them off.

import {
  findIncludedCustomerPrice,
  listDocumentResources,
  pickAttribute,
  pickCreatedResource,
  pickListedAttribute,
  pickResources,
  type AppleReleaseClient,
} from '#src/apple/client';
import type { ApplePrice } from '#src/apple/prices';
import {
  createOfferTermsLabel,
  findPricePointId,
  listEqualPricePoints,
  type AppleSubscriptionGroups,
  type CustomOfferCode,
  type EqualPricePoint,
  type SubscriptionOfferCode,
} from '#src/apple/subscriptions';
import type { LaunchSettings } from '#src/settings/launch-settings';
import type {
  StoreAccess,
  StoreChange,
  StoreSurface,
  SurfacePlan,
} from '#src/store-sync/store-surface';
import { pickFields } from '#src/unknown-fields';

/** The group, subscription, offer code and custom code lists allow at most 200 per page. */
const LIST_PAGE_SIZE = 200;

/** One offer code of launch.config.ts, with the subscription it belongs to. */
interface PlannedOfferCode {
  productId: string;
  offerName: string;
  label: string;
  basePrice: ApplePrice;
  offerCode: SubscriptionOfferCode;
}

/**
 * What one offer code needs. liveOfferCodeId is null when App Store Connect does not have
 * it yet, and offerPrices is null when its subscription does not exist yet either.
 */
interface OfferCodeUpsert {
  plannedOfferCode: PlannedOfferCode;
  liveOfferCodeId: string | null;
  offerPrices: EqualPricePoint[] | null;
  newCustomCodes: string[];
  changes: StoreChange[];
}

/** The terms and buyers of an offer code as App Store Connect has them. */
interface LiveOfferCode {
  id: string;
  label: string;
}

export const appleOfferCodesSurface: StoreSurface = {
  name: 'offer codes',
  store: 'apple',
  planChanges: planAppleOfferCodes,
};

async function planAppleOfferCodes(
  settings: LaunchSettings,
  storeAccess: StoreAccess,
): Promise<SurfacePlan | null> {
  const iosApp = settings.ios;
  const hasNoIosApp = iosApp == null;

  if (hasNoIosApp) {
    return null;
  }

  const plannedOfferCodes = listPlannedOfferCodes(iosApp.subscriptionGroups ?? null);
  const hasNoPlannedOfferCodes = plannedOfferCodes.length == 0;

  if (hasNoPlannedOfferCodes) {
    return null;
  }

  const client = await storeAccess.getAppleClient();
  const appleApp = await client.findApp(iosApp.bundleId);
  const liveSubscriptionIds = await listLiveSubscriptionIds(client, appleApp.id);
  const liveOfferCodesBySubscription = new Map<string, Promise<Map<string, LiveOfferCode>>>();

  // Offer codes of one subscription share one list request.
  function getLiveOfferCodes(
    subscriptionId: string,
    basePrice: ApplePrice,
  ): Promise<Map<string, LiveOfferCode>> {
    const listedOfferCodes = liveOfferCodesBySubscription.get(subscriptionId);
    const isListed = listedOfferCodes != null;

    if (isListed) {
      return listedOfferCodes;
    }

    const listingOfferCodes = listLiveOfferCodes(client, subscriptionId, basePrice);
    liveOfferCodesBySubscription.set(subscriptionId, listingOfferCodes);

    return listingOfferCodes;
  }

  const offerCodeUpserts = await Promise.all(
    plannedOfferCodes.map(async function findOfferCodeUpsert(plannedOfferCode) {
      const subscriptionId = liveSubscriptionIds.get(plannedOfferCode.productId) ?? null;
      const hasNoSubscription = subscriptionId == null;

      if (hasNoSubscription) {
        return listOfferCodeChanges(plannedOfferCode, null, [], null);
      }

      const liveOfferCodes = await getLiveOfferCodes(subscriptionId, plannedOfferCode.basePrice);
      const liveOfferCode = liveOfferCodes.get(plannedOfferCode.offerName) ?? null;
      const hasNoLiveOfferCode = liveOfferCode == null;

      if (hasNoLiveOfferCode) {
        const offerPrices = await listOfferPrices(client, subscriptionId, plannedOfferCode);

        return listOfferCodeChanges(plannedOfferCode, null, [], offerPrices);
      }

      const liveCustomCodes = await listLiveCustomCodes(client, liveOfferCode.id);

      return listOfferCodeChanges(plannedOfferCode, liveOfferCode, liveCustomCodes, null);
    }),
  );
  const filteringChangedOfferCodes = offerCodeUpserts.filter(
    function isChangedOfferCode(offerCodeUpsert) {
      return offerCodeUpsert.changes.length > 0;
    },
  );
  const changes = filteringChangedOfferCodes.flatMap(function pickChanges(offerCodeUpsert) {
    return offerCodeUpsert.changes;
  });

  async function applyChanges(): Promise<void> {
    let subscriptionIds = liveSubscriptionIds;
    const hasNewSubscription = filteringChangedOfferCodes.some(
      function isOfNewSubscription(offerCodeUpsert) {
        return !subscriptionIds.has(offerCodeUpsert.plannedOfferCode.productId);
      },
    );

    // The subscriptions surface runs first and creates the missing subscriptions.
    if (hasNewSubscription) {
      subscriptionIds = await listLiveSubscriptionIds(client, appleApp.id);
    }

    for (const offerCodeUpsert of filteringChangedOfferCodes) {
      // biome-ignore lint/performance/noAwaitInLoops: one offer code at a time, so a failure stops at a known offer code.
      await saveOfferCode(client, subscriptionIds, offerCodeUpsert);
    }
  }

  return {
    surface: appleOfferCodesSurface.name,
    store: appleOfferCodesSurface.store,
    changes,
    manualBlockers: [],
    applyChanges,
  };
}

function listPlannedOfferCodes(
  subscriptionGroups: AppleSubscriptionGroups | null,
): PlannedOfferCode[] {
  const plannedOfferCodes: PlannedOfferCode[] = [];

  for (const [groupName, subscriptionGroup] of Object.entries(subscriptionGroups ?? {})) {
    for (const [productId, subscription] of Object.entries(subscriptionGroup.subscriptions)) {
      for (const [offerName, offerCode] of Object.entries(subscription.offerCodes ?? {})) {
        plannedOfferCodes.push({
          productId,
          offerName,
          label: `ios.subscriptionGroups.${groupName}.subscriptions.${productId}.offerCodes.${offerName}`,
          basePrice: subscription.price,
          offerCode,
        });
      }
    }
  }

  return plannedOfferCodes;
}

/**
 * Subscription ids per product id, across every group of the app.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-subscriptiongroups
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-subscriptiongroups-_id_-subscriptions
 */
async function listLiveSubscriptionIds(
  client: AppleReleaseClient,
  appId: string,
): Promise<Map<string, string>> {
  const groupsDocument = await client.request(
    'GET',
    `/apps/${appId}/subscriptionGroups?fields[subscriptionGroups]=referenceName&limit=${LIST_PAGE_SIZE}`,
  );
  const subscriptionsDocuments = await Promise.all(
    pickResources(groupsDocument).map(function getGroupSubscriptions(liveGroup) {
      return client.request(
        'GET',
        `/subscriptionGroups/${liveGroup.id}/subscriptions?fields[subscriptions]=productId&limit=${LIST_PAGE_SIZE}`,
      );
    }),
  );
  const subscriptionIds = new Map<string, string>();

  for (const subscriptionsDocument of subscriptionsDocuments) {
    for (const liveSubscription of pickResources(subscriptionsDocument)) {
      const productId = pickAttribute(liveSubscription, 'productId');
      const hasProductId = productId != null;

      if (hasProductId) {
        subscriptionIds.set(productId, liveSubscription.id);
      }
    }
  }

  return subscriptionIds;
}

/**
 * Live offer codes per name, each with its terms read from the base territory.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-subscriptions-_id_-offercodes
 */
async function listLiveOfferCodes(
  client: AppleReleaseClient,
  subscriptionId: string,
  basePrice: ApplePrice,
): Promise<Map<string, LiveOfferCode>> {
  const offerCodesDocument = await client.request(
    'GET',
    `/subscriptions/${subscriptionId}/offerCodes?fields[subscriptionOfferCodes]=name,customerEligibilities,offerEligibility,offerMode,duration,numberOfPeriods&limit=${LIST_PAGE_SIZE}`,
  );
  const liveOfferCodes = await Promise.all(
    listDocumentResources(offerCodesDocument).map(async function getLiveOfferCode(offerCodeFields) {
      const offerCodeId = String(offerCodeFields['id']);
      const offerMode = pickListedAttribute(offerCodeFields, 'offerMode');
      let amount: string | null = null;
      const isPaidOffer = offerMode != 'FREE_TRIAL';

      if (isPaidOffer) {
        amount = await getLiveOfferAmount(client, offerCodeId, basePrice.territory);
      }

      const attributes = pickFields(offerCodeFields['attributes']);
      const periods = attributes?.['numberOfPeriods'];
      let periodCount: number | null = null;
      const isPeriodCount = typeof periods == 'number';

      if (isPeriodCount) {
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
    const hasName = name != null;

    if (hasName) {
      liveOfferCodesByName.set(name, liveOfferCode);
    }
  }

  return liveOfferCodesByName;
}

function listEligibilities(candidate: unknown): string[] {
  const isList = Array.isArray(candidate);

  if (!isList) {
    return [];
  }

  return candidate.map(String);
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-subscriptionoffercodes-_id_-prices */
async function getLiveOfferAmount(
  client: AppleReleaseClient,
  offerCodeId: string,
  territory: string,
): Promise<string | null> {
  const pricesDocument = await client.request(
    'GET',
    `/subscriptionOfferCodes/${offerCodeId}/prices?filter[territory]=${encodeURIComponent(territory)}&include=subscriptionPricePoint&fields[subscriptionOfferCodePrices]=subscriptionPricePoint&fields[subscriptionPricePoints]=customerPrice&limit=1`,
  );
  const [livePrice] = listDocumentResources(pricesDocument);
  const hasNoLivePrice = livePrice == null;

  if (hasNoLivePrice) {
    return null;
  }

  return findIncludedCustomerPrice(
    pricesDocument,
    livePrice,
    'subscriptionPricePoint',
    'subscriptionPricePoints',
  );
}

/** Live custom codes, each as one label such as "500 codes until 2027-01-31". */
async function listLiveCustomCodes(
  client: AppleReleaseClient,
  offerCodeId: string,
): Promise<[string, string][]> {
  const customCodesDocument = await client.request(
    'GET',
    `/subscriptionOfferCodes/${offerCodeId}/customCodes?fields[subscriptionOfferCodeCustomCodes]=customCode,numberOfCodes,expirationDate&limit=${LIST_PAGE_SIZE}`,
  );
  const liveCustomCodes: [string, string][] = [];

  for (const customCodeFields of listDocumentResources(customCodesDocument)) {
    const customCode = pickListedAttribute(customCodeFields, 'customCode');
    const attributes = pickFields(customCodeFields['attributes']);
    const hasCustomCode = customCode != null;

    if (hasCustomCode) {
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
async function listOfferPrices(
  client: AppleReleaseClient,
  subscriptionId: string,
  plannedOfferCode: PlannedOfferCode,
): Promise<EqualPricePoint[]> {
  const territory = plannedOfferCode.basePrice.territory;
  let offerAmount = plannedOfferCode.basePrice.amount;
  const plannedOfferAmount = plannedOfferCode.offerCode.amount;
  const hasPlannedOfferAmount = plannedOfferAmount != null;

  if (hasPlannedOfferAmount) {
    offerAmount = plannedOfferAmount;
  }

  const pricePointId = await findPricePointId(
    client,
    subscriptionId,
    plannedOfferCode.label,
    territory,
    offerAmount,
  );

  return listEqualPricePoints(client, territory, pricePointId);
}

function listOfferCodeChanges(
  plannedOfferCode: PlannedOfferCode,
  liveOfferCode: LiveOfferCode | null,
  liveCustomCodes: [string, string][],
  offerPrices: EqualPricePoint[] | null,
): OfferCodeUpsert {
  const { productId, offerName, label, offerCode } = plannedOfferCode;
  const changes: StoreChange[] = [];
  const plannedOfferCodeLabel = createOfferCodeLabel(
    offerCode.customerEligibilities,
    offerCode.offerEligibility,
    createOfferTermsLabel(offerCode),
  );
  const hasNoLiveOfferCode = liveOfferCode == null;

  if (hasNoLiveOfferCode) {
    changes.push({
      field: `${productId}.offerCodes.${offerName}`,
      live: null,
      planned: plannedOfferCodeLabel,
    });
  }

  const isOfferCodeChanged = liveOfferCode != null && liveOfferCode.label != plannedOfferCodeLabel;

  if (isOfferCodeChanged) {
    throw new Error(
      `${label} is ${plannedOfferCodeLabel}, but App Store Connect has ${liveOfferCode.label}. Apple cannot edit an offer code; turn it off in App Store Connect and give the new offer another name, then run sync again.`,
    );
  }

  const liveCustomCodeLabels = new Map(liveCustomCodes);
  const newCustomCodes: string[] = [];

  for (const [customCode, plannedCustomCode] of Object.entries(offerCode.customCodes ?? {})) {
    const plannedCustomCodeLabel = createCustomCodeLabel(plannedCustomCode);
    const liveCustomCodeLabel = liveCustomCodeLabels.get(customCode) ?? null;
    const isNewCustomCode = liveCustomCodeLabel == null;

    if (isNewCustomCode) {
      newCustomCodes.push(customCode);
      changes.push({
        field: `${productId}.offerCodes.${offerName}.customCodes.${customCode}`,
        live: null,
        planned: plannedCustomCodeLabel,
      });

      continue;
    }

    const isCustomCodeChanged = liveCustomCodeLabel != plannedCustomCodeLabel;

    if (isCustomCodeChanged) {
      throw new Error(
        `${label}.customCodes.${customCode} is ${plannedCustomCodeLabel}, but App Store Connect has ${liveCustomCodeLabel}. Apple cannot edit a custom code; turn it off in App Store Connect and use a new code, then run sync again.`,
      );
    }
  }

  return {
    plannedOfferCode,
    liveOfferCodeId: liveOfferCode?.id ?? null,
    offerPrices,
    newCustomCodes,
    changes,
  };
}

/** Who may redeem an offer code and its terms as one line, such as "EXPIRED STACK_WITH_INTRO_OFFERS FREE_TRIAL ONE_MONTH x1". */
function createOfferCodeLabel(
  customerEligibilities: readonly string[],
  offerEligibility: string | null,
  termsLabel: string,
): string {
  const sortedEligibilities = [...customerEligibilities].sort().join(',');

  return `${sortedEligibilities} ${offerEligibility} ${termsLabel}`;
}

function createCustomCodeLabel(customCode: CustomOfferCode): string {
  const countLabel = `${customCode.count} codes`;
  const hasNoExpiry = customCode.expires == null;

  if (hasNoExpiry) {
    return countLabel;
  }

  return `${countLabel} until ${customCode.expires}`;
}

async function saveOfferCode(
  client: AppleReleaseClient,
  subscriptionIds: Map<string, string>,
  offerCodeUpsert: OfferCodeUpsert,
): Promise<void> {
  const plannedOfferCode = offerCodeUpsert.plannedOfferCode;
  const liveOfferCodeId = offerCodeUpsert.liveOfferCodeId;
  const isNewOfferCode = liveOfferCodeId == null;
  let offerCodeId: string;

  if (isNewOfferCode) {
    const subscriptionId = subscriptionIds.get(plannedOfferCode.productId);
    const hasNoSubscription = subscriptionId == null;

    if (hasNoSubscription) {
      throw new Error(
        `${plannedOfferCode.label}: App Store Connect has no subscription ${plannedOfferCode.productId}.`,
      );
    }

    const offerPrices =
      offerCodeUpsert.offerPrices ??
      (await listOfferPrices(client, subscriptionId, plannedOfferCode));

    offerCodeId = await createOfferCode(client, subscriptionId, plannedOfferCode, offerPrices);
  } else {
    offerCodeId = liveOfferCodeId;
  }

  const plannedCustomCodes = plannedOfferCode.offerCode.customCodes ?? {};

  for (const customCode of offerCodeUpsert.newCustomCodes) {
    const plannedCustomCode = plannedCustomCodes[customCode];
    const hasPlannedCustomCode = plannedCustomCode != null;

    if (hasPlannedCustomCode) {
      // biome-ignore lint/performance/noAwaitInLoops: one custom code at a time, so a failure stops at a known code.
      await createCustomCode(client, offerCodeId, customCode, plannedCustomCode);
    }
  }
}

/**
 * Creates the offer code with its price in every territory in one request. A free trial
 * names the territories only.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-subscriptionoffercodes
 */
async function createOfferCode(
  client: AppleReleaseClient,
  subscriptionId: string,
  plannedOfferCode: PlannedOfferCode,
  offerPrices: EqualPricePoint[],
): Promise<string> {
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

/** @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-subscriptionoffercodecustomcodes */
async function createCustomCode(
  client: AppleReleaseClient,
  offerCodeId: string,
  customCode: string,
  plannedCustomCode: CustomOfferCode,
): Promise<void> {
  const attributes: Record<string, unknown> = {
    customCode,
    numberOfCodes: plannedCustomCode.count,
  };
  const hasExpiry = plannedCustomCode.expires != null;

  if (hasExpiry) {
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
