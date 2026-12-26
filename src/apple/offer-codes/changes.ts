import { createOfferTermsLabel } from '#src/apple/subscriptions/changes';
import type { EqualPricePoint } from '#src/apple/subscriptions/prices';
import type { StoreChange } from '#src/store-sync/store-surface';
import {
  type PlannedOfferCode,
  type LiveOfferCode,
  createOfferCodeLabel,
  createCustomCodeLabel,
} from '#src/apple/offer-codes/live-state';

/**
 * What one offer code needs. liveOfferCodeId is null when App Store Connect does not have
 * it yet, and offerPrices is null when its subscription does not exist yet either.
 */
export interface OfferCodeUpsert {
  plannedOfferCode: PlannedOfferCode;
  liveOfferCodeId: string | null;
  offerPrices: EqualPricePoint[] | null;
  newCustomCodes: string[];
  changes: StoreChange[];
}

interface ListOfferCodeChangesOptions {
  plannedOfferCode: PlannedOfferCode;
  liveOfferCode: LiveOfferCode | null;
  liveCustomCodes: [string, string][];
  offerPrices: EqualPricePoint[] | null;
}

export function listOfferCodeChanges({
  plannedOfferCode,
  liveOfferCode,
  liveCustomCodes,
  offerPrices,
}: ListOfferCodeChangesOptions): OfferCodeUpsert {
  const { productId, offerName, label, offerCode } = plannedOfferCode;
  const changes: StoreChange[] = [];
  const plannedOfferCodeLabel = createOfferCodeLabel(
    offerCode.customerEligibilities,
    offerCode.offerEligibility,
    createOfferTermsLabel(offerCode),
  );

  if (liveOfferCode == null) {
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

    if (liveCustomCodeLabel == null) {
      newCustomCodes.push(customCode);
      changes.push({
        field: `${productId}.offerCodes.${offerName}.customCodes.${customCode}`,
        live: null,
        planned: plannedCustomCodeLabel,
      });

      continue;
    }

    if (liveCustomCodeLabel != plannedCustomCodeLabel) {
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
