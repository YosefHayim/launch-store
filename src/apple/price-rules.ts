// The rules every Apple price follows: the app price, in-app purchases, subscriptions and offers.

import {
  type AppleResource,
  pickAttribute,
  pickListedAttribute,
} from '#src/apple/connection/documents';
import type { ApplePrice } from '#src/apple/prices';

/** The live and the planned price as the text a plan shows, such as "4.99 USA". */
interface PriceChange {
  live: string | null;
  planned: string;
}

/** Today in UTC, such as "2026-06-15", the way Apple writes the dates of a price. */
export function getTodayDate(): string {
  return new Date().toISOString().slice(0, 10);
}

export const priceRules = {
  /** The change to show, or null when the live price is already the planned amount. */
  findChange(livePrice: string | null, plannedPrice: ApplePrice): PriceChange | null {
    const planned = `${plannedPrice.amount} ${plannedPrice.territory}`;

    if (livePrice == null) {
      return { live: null, planned };
    }

    if (Number(livePrice) == Number(plannedPrice.amount)) {
      return null;
    }

    return { live: `${livePrice} ${plannedPrice.territory}`, planned };
  },

  /** The Apple price tier with the planned amount. Refuses an amount that Apple does not sell at. */
  findTier(
    pricePoints: readonly AppleResource[],
    plannedPrice: ApplePrice,
    label: string,
  ): AppleResource {
    const plannedTier = pricePoints.find(function isPlannedTier(pricePoint) {
      const customerPrice = pickAttribute(pricePoint, 'customerPrice');

      return customerPrice != null && Number(customerPrice) == Number(plannedPrice.amount);
    });

    if (plannedTier == null) {
      throw new Error(
        `${label}: Apple has no ${plannedPrice.amount} price in ${plannedPrice.territory}. Pick an Apple price tier.`,
      );
    }

    return plannedTier;
  },

  /** Whether a price counts today: it has started and has not ended. */
  isInForce(priceFields: Record<string, unknown>, today: string): boolean {
    const startDate = pickListedAttribute(priceFields, 'startDate');
    const hasStarted = startDate == null || startDate <= today;

    return hasStarted && !priceRules.hasEnded(priceFields, today);
  },

  /** Whether a price or an offer is over. It no longer counts on its end date. */
  hasEnded(priceFields: Record<string, unknown>, today: string): boolean {
    const endDate = pickListedAttribute(priceFields, 'endDate');

    return endDate != null && endDate <= today;
  },
};
