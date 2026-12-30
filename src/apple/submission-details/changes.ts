import type { ManualBlocker } from '#src/preflight/manual-blockers';
import type { StoreChange } from '#src/store-sync/store-surface';
import { isAllowedChoice } from '#src/unknown-fields';
import { pickAttribute, type AppleResource } from '#src/apple/documents';
import type {
  AgeRatingAnswers,
  AppCategorySettings,
  SubmissionDetailsSettings,
} from '#src/apple/submission-details/settings';
import {
  type CategoryIdsBySlot,
  CATEGORY_SLOTS,
  type AppInfoSnapshot,
} from '#src/apple/submission-details/live-state';

/** @see https://developer.apple.com/documentation/appstoreconnectapi/appstoreversionstate */
const EDITABLE_VERSION_STATES = [
  'PREPARE_FOR_SUBMISSION',
  'DEVELOPER_REJECTED',
  'REJECTED',
  'METADATA_REJECTED',
  'INVALID_BINARY',
] as const;

const HIDDEN_SECRET = '(hidden)';

/** The plan line for a version that launch creates. Every area of that version lists it. */
export const NEW_VERSION_FIELD = 'appStoreVersion';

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

export function listVersionChanges(
  editableVersion: AppleResource | null,
  version: string,
): StoreChange[] {
  if (editableVersion == null) {
    return [{ field: NEW_VERSION_FIELD, live: null, planned: version }];
  }

  return [];
}

interface ListVersionEditBlockersOptions {
  editableVersion: AppleResource | null;
  appInfo: Pick<AppInfoSnapshot, 'isEditable'>;
  version: string;
  hasChanges: boolean;
}

export function listVersionEditBlockers({
  editableVersion,
  appInfo,
  version,
  hasChanges,
}: ListVersionEditBlockersOptions): ManualBlocker[] {
  const hasNoVersion = editableVersion == null;

  // ensureVersion creates the version and a new editable app info.
  if (hasNoVersion || !hasChanges) {
    return [];
  }

  const liveVersion = pickAttribute(editableVersion, 'versionString');

  if (liveVersion != version) {
    return [
      {
        code: 'APPLE_VERSION_MISMATCH',
        store: 'apple',
        label: 'Another version is open for editing',
        detail: `App Store Connect has version ${String(liveVersion)} open, but launch.config.ts declares ${version}. Rename or remove the open version, then run launch sync again.`,
        url: 'https://appstoreconnect.apple.com/apps',
        source:
          'https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-appstoreversions-_id_',
      },
    ];
  }

  const versionStatus = pickAttribute(editableVersion, 'appStoreState');
  const isVersionEditable = isAllowedChoice(versionStatus, EDITABLE_VERSION_STATES);

  if (!isVersionEditable || !appInfo.isEditable) {
    return [
      {
        code: 'APPLE_VERSION_LOCKED',
        store: 'apple',
        label: 'The version is locked',
        detail: `Version ${version} is ${String(versionStatus)}. Store details can change only while the version is being prepared or after a rejection.`,
        url: 'https://appstoreconnect.apple.com/apps',
        source: 'https://developer.apple.com/documentation/appstoreconnectapi/appstoreversionstate',
        leavesOut: 'area',
      },
    ];
  }

  return [];
}
