import type { StoreChange } from '#src/store-sync/store-surface';
import type {
  AgeRatingAnswers,
  AppCategorySettings,
  SubmissionDetailsSettings,
} from '#src/apple/submission-details/settings';
import { type CategoryIdsBySlot, CATEGORY_SLOTS } from '#src/apple/versions/app-info';

const HIDDEN_SECRET = '(hidden)';

/** One App Store Connect attribute the settings file declares. */
export interface PlannedAttribute {
  field: string;
  planned: string | boolean | null;
  isSecret: boolean;
}

export function listAgeRatingAttributes(
  ageRatingAnswers: AgeRatingAnswers | undefined,
): PlannedAttribute[] {
  if (ageRatingAnswers == null) {
    return [];
  }

  return Object.entries(ageRatingAnswers).flatMap(function pickPlannedAnswer([question, answer]) {
    if (answer == null) {
      return [];
    }

    return [{ field: question, planned: answer, isSecret: false }];
  });
}

/** A declared category list manages all six slots; a slot it leaves out is cleared. */
export function listCategoryAttributes(
  appCategories: AppCategorySettings | undefined,
): PlannedAttribute[] {
  if (appCategories == null) {
    return [];
  }

  const plannedCategoryIds: CategoryIdsBySlot = {
    primaryCategory: appCategories.primary,
    primarySubcategoryOne: appCategories.primarySubcategories?.[0] ?? null,
    primarySubcategoryTwo: appCategories.primarySubcategories?.[1] ?? null,
    secondaryCategory: appCategories.secondary ?? null,
    secondarySubcategoryOne: appCategories.secondarySubcategories?.[0] ?? null,
    secondarySubcategoryTwo: appCategories.secondarySubcategories?.[1] ?? null,
  };

  return CATEGORY_SLOTS.map(function pickPlannedCategory(slot) {
    return { field: slot, planned: plannedCategoryIds[slot], isSecret: false };
  });
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-appstorereviewdetails-_id_ */
export function listReviewAttributes(
  submissionDetails: SubmissionDetailsSettings,
  demoAccountPassword: string | null,
): PlannedAttribute[] {
  const plannedAttributes: PlannedAttribute[] = [];
  const reviewContact = submissionDetails.reviewContact;

  if (reviewContact != null) {
    plannedAttributes.push(
      { field: 'contactFirstName', planned: reviewContact.firstName, isSecret: false },
      { field: 'contactLastName', planned: reviewContact.lastName, isSecret: false },
      { field: 'contactPhone', planned: reviewContact.phone, isSecret: false },
      { field: 'contactEmail', planned: reviewContact.email, isSecret: false },
    );
  }

  const demoAccount = submissionDetails.demoAccount;

  if (demoAccount != null) {
    plannedAttributes.push({
      field: 'demoAccountRequired',
      planned: demoAccount.required,
      isSecret: false,
    });
  }

  if (demoAccount?.required == true) {
    plannedAttributes.push(
      { field: 'demoAccountName', planned: demoAccount?.name ?? null, isSecret: false },
      { field: 'demoAccountPassword', planned: demoAccountPassword, isSecret: true },
    );
  }

  const reviewNotes = submissionDetails.reviewNotes;

  if (reviewNotes != null) {
    plannedAttributes.push({ field: 'notes', planned: reviewNotes, isSecret: false });
  }

  return plannedAttributes;
}

export function listChangedAttributes(
  group: string,
  liveAttributes: Record<string, unknown> | null,
  plannedAttributes: readonly PlannedAttribute[],
): StoreChange[] {
  return plannedAttributes.flatMap(function compareAttribute(plannedAttribute) {
    const live = describeStoreAnswer(liveAttributes?.[plannedAttribute.field]);
    const planned = describeStoreAnswer(plannedAttribute.planned);

    if (live == planned) {
      return [];
    }

    const field = `${group}.${plannedAttribute.field}`;

    if (plannedAttribute.isSecret) {
      return [{ field, live: hideSecret(live), planned: hideSecret(planned) }];
    }

    return [{ field, live, planned }];
  });
}

function describeStoreAnswer(answer: unknown): string | null {
  if (answer == null) {
    return null;
  }

  return String(answer);
}

function hideSecret(secret: string | null): string | null {
  if (secret == null) {
    return null;
  }

  return HIDDEN_SECRET;
}
