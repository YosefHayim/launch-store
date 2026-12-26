import type { AppleReleaseClient } from '#src/apple/client';
import type { StoreChange } from '#src/store-sync/store-surface';
import {
  type LiveSubscription,
  type LiveGroup,
  getLiveSubscription,
  type OfferTerms,
} from '#src/apple/subscriptions/live-state';
import {
  type AppleSubscription,
  type AppleSubscriptionGroup,
  SUBSCRIPTION_GROUPS_LABEL,
} from '#src/apple/subscriptions/settings';

/** What one subscription needs: liveSubscription is null when App Store Connect does not have it yet. */
export interface SubscriptionUpsert {
  productId: string;
  label: string;
  liveSubscription: LiveSubscription | null;
  plannedSubscription: AppleSubscription;
  changes: StoreChange[];
}

/** What one group needs: changes hold the group's own changes and its subscriptions' changes. */
export interface GroupUpsert {
  groupName: string;
  liveGroup: LiveGroup | null;
  plannedGroup: AppleSubscriptionGroup;
  changes: StoreChange[];
  subscriptionUpserts: SubscriptionUpsert[];
}

interface ListGroupChangesOptions {
  client: AppleReleaseClient;
  groupName: string;
  liveGroup: LiveGroup | null;
  plannedGroup: AppleSubscriptionGroup;
}

export async function listGroupChanges({
  client,
  groupName,
  liveGroup,
  plannedGroup,
}: ListGroupChangesOptions): Promise<GroupUpsert> {
  const changes: StoreChange[] = [];

  if (liveGroup == null) {
    changes.push({ field: `${groupName}.referenceName`, live: null, planned: groupName });
  }

  for (const [locale, plannedLocalization] of Object.entries(plannedGroup.localizations)) {
    const liveName = liveGroup?.localizationsByLocale.get(locale)?.name ?? null;

    if (liveName != plannedLocalization.name) {
      changes.push({
        field: `${groupName}.${locale}.name`,
        live: liveName,
        planned: plannedLocalization.name,
      });
    }
  }

  const subscriptionUpserts = await Promise.all(
    Object.entries(plannedGroup.subscriptions).map(async function findSubscriptionUpsert([
      productId,
      plannedSubscription,
    ]) {
      const liveSubscription = await getLiveSubscription(
        client,
        liveGroup?.subscriptionsByProductId.get(productId),
        plannedSubscription,
      );

      return listSubscriptionChanges({
        label: `${SUBSCRIPTION_GROUPS_LABEL}.${groupName}.subscriptions.${productId}`,
        productId,
        liveSubscription,
        plannedSubscription,
      });
    }),
  );

  for (const subscriptionUpsert of subscriptionUpserts) {
    changes.push(...subscriptionUpsert.changes);
  }

  return { groupName, liveGroup, plannedGroup, changes, subscriptionUpserts };
}

interface ListSubscriptionChangesOptions {
  label: string;
  productId: string;
  liveSubscription: LiveSubscription | null;
  plannedSubscription: AppleSubscription;
}

function listSubscriptionChanges({
  label,
  productId,
  liveSubscription,
  plannedSubscription,
}: ListSubscriptionChangesOptions): SubscriptionUpsert {
  const changes: StoreChange[] = [];
  const liveSummary = liveSubscription?.summary ?? null;
  const liveReferenceName = liveSummary?.referenceName ?? null;

  if (liveReferenceName != plannedSubscription.referenceName) {
    changes.push({
      field: `${productId}.referenceName`,
      live: liveReferenceName,
      planned: plannedSubscription.referenceName,
    });
  }

  const livePeriod = liveSummary?.period ?? null;

  if (livePeriod != plannedSubscription.period) {
    changes.push({
      field: `${productId}.period`,
      live: livePeriod,
      planned: plannedSubscription.period,
    });
  }

  for (const [locale, plannedLocalization] of Object.entries(plannedSubscription.localizations)) {
    const liveLocalization = liveSubscription?.localizationsByLocale.get(locale);
    const liveName = liveLocalization?.name ?? null;
    const liveDescription = liveLocalization?.description ?? null;
    const isNameChanged = liveName != plannedLocalization.name;
    const isDescriptionChanged = liveDescription != plannedLocalization.description;

    if (isNameChanged) {
      changes.push({
        field: `${productId}.${locale}.name`,
        live: liveName,
        planned: plannedLocalization.name,
      });
    }

    if (isDescriptionChanged) {
      changes.push({
        field: `${productId}.${locale}.description`,
        live: liveDescription,
        planned: plannedLocalization.description,
      });
    }
  }

  const plannedPrice = plannedSubscription.price;
  const livePrice = liveSubscription?.livePrice ?? null;
  const isPriceChanged = livePrice == null || Number(livePrice) != Number(plannedPrice.amount);

  if (isPriceChanged) {
    let livePriceLabel: string | null = null;

    if (livePrice != null) {
      livePriceLabel = `${livePrice} ${plannedPrice.territory}`;
    }

    changes.push({
      field: `${productId}.price`,
      live: livePriceLabel,
      planned: `${plannedPrice.amount} ${plannedPrice.territory}`,
    });
  }

  const plannedOffer = plannedSubscription.introductoryOffer;

  if (plannedOffer != null) {
    const liveOffer = liveSubscription?.liveOffer ?? null;
    const plannedOfferLabel = createOfferTermsLabel(plannedOffer);
    const hasLiveOffer = liveOffer != null;

    if (!hasLiveOffer) {
      changes.push({
        field: `${productId}.introductoryOffer`,
        live: null,
        planned: plannedOfferLabel,
      });
    }

    const liveOfferLabel = createOfferTermsLabel(liveOffer);
    const isOfferChanged = hasLiveOffer && liveOfferLabel != plannedOfferLabel;

    if (isOfferChanged) {
      throw new Error(
        `${label}.introductoryOffer is ${plannedOfferLabel}, but App Store Connect has ${liveOfferLabel}. Apple cannot edit an introductory offer; delete it in App Store Connect, then run sync again.`,
      );
    }
  }

  return { productId, label, liveSubscription, plannedSubscription, changes };
}

/** Offer terms as one line, such as "FREE_TRIAL ONE_WEEK x1" or "PAY_AS_YOU_GO ONE_MONTH x3 at 0.99". */
export function createOfferTermsLabel(offerTerms: OfferTerms | null): string {
  if (offerTerms == null) {
    return 'none';
  }

  const termsLabel = `${offerTerms.mode} ${offerTerms.duration} x${offerTerms.periods}`;
  const isFreeTrial = offerTerms.mode == 'FREE_TRIAL';
  const hasNoAmount = offerTerms.amount == null;

  if (isFreeTrial || hasNoAmount) {
    return termsLabel;
  }

  return `${termsLabel} at ${Number(offerTerms.amount)}`;
}

export function hasFieldChange(subscriptionUpsert: SubscriptionUpsert, fieldName: string): boolean {
  const changedField = `${subscriptionUpsert.productId}.${fieldName}`;

  return subscriptionUpsert.changes.some(function isFieldChange(change) {
    return change.field == changedField;
  });
}
