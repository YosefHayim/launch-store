// App Store submission details that launch keeps in line with launch.config.ts:
// the age rating, the app categories, the App Review contact, the demo account,
// and the notes for App Review.

import type { LaunchSettings } from '#src/settings/launch-settings';
import type { ManualBlocker } from '#src/preflight/manual-blockers';
import type {
  StoreAccess,
  StoreChange,
  StoreSurface,
  SurfacePlan,
} from '#src/store-sync/store-surface';
import { pickFields, pickString, requireFields, requireString } from '#src/unknown-fields';
import {
  isMissingResource,
  pickAttribute,
  pickSingleResource,
  type AppleDocument,
  type AppleReleaseClient,
  type AppleResource,
} from '#src/apple/client';

/** @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-ageratingdeclarations-_id_ */
const AGE_RATING_YES_NO_QUESTIONS = [
  'advertising',
  'ageAssurance',
  'datingAndRelationships',
  'gambling',
  'healthOrWellnessTopics',
  'lootBox',
  'messagingAndChat',
  'parentalControls',
  'sharedLocation',
  'socialMedia',
  'socialMediaAgeRestricted',
  'unrestrictedWebAccess',
  'userGeneratedContent',
] as const;

const AGE_RATING_FREQUENCY_QUESTIONS = [
  'alcoholTobaccoOrDrugUseOrReferences',
  'contests',
  'gamblingSimulated',
  'gunsOrOtherWeapons',
  'horrorOrFearThemes',
  'matureOrSuggestiveThemes',
  'medicalOrTreatmentInformation',
  'profanityOrCrudeHumor',
  'sexualContentGraphicAndNudity',
  'sexualContentOrNudity',
  'violenceCartoonOrFantasy',
  'violenceRealistic',
  'violenceRealisticProlongedGraphicOrSadistic',
] as const;

const AGE_RATING_FREQUENCIES = [
  'NONE',
  'INFREQUENT_OR_MILD',
  'FREQUENT_OR_INTENSE',
  'INFREQUENT',
  'FREQUENT',
] as const;

const KIDS_AGE_BANDS = ['FIVE_AND_UNDER', 'SIX_TO_EIGHT', 'NINE_TO_ELEVEN'] as const;

const AGE_RATING_OVERRIDES = [
  'NONE',
  'NINE_PLUS',
  'THIRTEEN_PLUS',
  'SIXTEEN_PLUS',
  'EIGHTEEN_PLUS',
  'UNRATED',
] as const;

const KOREA_AGE_RATING_OVERRIDES = [
  'NONE',
  'ALL',
  'TWELVE_PLUS',
  'FIFTEEN_PLUS',
  'NINETEEN_PLUS',
] as const;

/** @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-appinfos-_id_ */
const CATEGORY_SLOTS = [
  'primaryCategory',
  'primarySubcategoryOne',
  'primarySubcategoryTwo',
  'secondaryCategory',
  'secondarySubcategoryOne',
  'secondarySubcategoryTwo',
] as const;

/** @see https://developer.apple.com/documentation/appstoreconnectapi/appinfo/attributes-data.dictionary */
const EDITABLE_APP_INFO_STATES = [
  'PREPARE_FOR_SUBMISSION',
  'DEVELOPER_REJECTED',
  'REJECTED',
] as const;

/** @see https://developer.apple.com/documentation/appstoreconnectapi/appstoreversionstate */
const EDITABLE_VERSION_STATES = [
  'PREPARE_FOR_SUBMISSION',
  'DEVELOPER_REJECTED',
  'REJECTED',
  'METADATA_REJECTED',
  'INVALID_BINARY',
] as const;

const SUBMISSION_DETAILS_LABEL = 'ios.submissionDetails';
const HIDDEN_SECRET = '(hidden)';

export type AgeRatingYesNoQuestion = (typeof AGE_RATING_YES_NO_QUESTIONS)[number];
export type AgeRatingFrequencyQuestion = (typeof AGE_RATING_FREQUENCY_QUESTIONS)[number];
export type AgeRatingFrequency = (typeof AGE_RATING_FREQUENCIES)[number];
export type KidsAgeBand = (typeof KIDS_AGE_BANDS)[number];
export type AgeRatingOverride = (typeof AGE_RATING_OVERRIDES)[number];
export type KoreaAgeRatingOverride = (typeof KOREA_AGE_RATING_OVERRIDES)[number];
export type CategorySlot = (typeof CATEGORY_SLOTS)[number];

export type AgeRatingYesNoAnswers = { [question in AgeRatingYesNoQuestion]?: boolean };

export type AgeRatingFrequencyAnswers = {
  [question in AgeRatingFrequencyQuestion]?: AgeRatingFrequency;
};

// A type alias, not an interface, so the answers can be listed with Object.entries.
export type AgeRatingDetails = {
  kidsAgeBand?: KidsAgeBand;
  ageRatingOverrideV2?: AgeRatingOverride;
  koreaAgeRatingOverride?: KoreaAgeRatingOverride;
  developerAgeRatingInfoUrl?: string;
  gracRatingClassificationNumber?: string;
};

/** Keys match the App Store Connect age rating declaration attributes. */
export type AgeRatingAnswers = AgeRatingYesNoAnswers & AgeRatingFrequencyAnswers & AgeRatingDetails;

/** Category ids such as GAMES or GAMES_PUZZLE, as App Store Connect lists them. */
export interface AppCategorySettings {
  primary: string;
  primarySubcategories?: string[];
  secondary?: string;
  secondarySubcategories?: string[];
}

export interface ReviewContact {
  firstName: string;
  lastName: string;
  phone: string;
  email: string;
}

/** The password never goes in launch.config.ts; it comes from the keychain or the environment. */
export interface DemoAccount {
  required: boolean;
  name?: string;
}

export interface SubmissionDetailsSettings {
  ageRating?: AgeRatingAnswers;
  categories?: AppCategorySettings;
  reviewContact?: ReviewContact;
  demoAccount?: DemoAccount;
  reviewNotes?: string;
}

type CategoryIdsBySlot = { [slot in CategorySlot]: string | null };

export interface AppInfoSnapshot {
  id: string;
  isEditable: boolean;
  ageRatingDeclarationId: string | null;
  ageRatingAttributes: Record<string, unknown> | null;
  categoryIds: CategoryIdsBySlot;
}

/** One App Store Connect attribute the settings file declares. */
interface PlannedAttribute {
  field: string;
  planned: string | boolean | null;
  isSecret: boolean;
}

export const submissionDetailsSurface: StoreSurface = {
  name: 'submissionDetails',
  store: 'apple',
  planChanges: planSubmissionDetails,
};

async function planSubmissionDetails(
  settings: LaunchSettings,
  storeAccess: StoreAccess,
): Promise<SurfacePlan | null> {
  const iosApp = settings.ios;
  const hasNoIosApp = iosApp == null;

  if (hasNoIosApp) {
    return null;
  }

  const submissionDetails = iosApp.submissionDetails;
  const hasNoSubmissionDetails = submissionDetails == null;

  if (hasNoSubmissionDetails) {
    return null;
  }

  const client = await storeAccess.getAppleClient();
  const appleApp = await client.findApp(iosApp.bundleId);
  const [appInfo, editableVersion, demoAccountPassword] = await Promise.all([
    getAppInfoSnapshot(client, appleApp.id),
    client.findEditableVersion(appleApp.id, iosApp.version),
    loadRequiredDemoAccountPassword(storeAccess, iosApp.bundleId, submissionDetails.demoAccount),
  ]);
  const reviewDetail = await findReviewDetail(client, editableVersion);

  const plannedAgeRatingAttributes = listAgeRatingAttributes(submissionDetails.ageRating);
  const plannedCategoryAttributes = listCategoryAttributes(submissionDetails.categories);
  const plannedReviewAttributes = listReviewAttributes(submissionDetails, demoAccountPassword);
  const ageRatingChanges = listChangedAttributes(
    'ageRating',
    appInfo.ageRatingAttributes,
    plannedAgeRatingAttributes,
  );
  const categoryChanges = listChangedAttributes(
    'categories',
    appInfo.categoryIds,
    plannedCategoryAttributes,
  );
  const reviewChanges = listChangedAttributes(
    'reviewDetail',
    reviewDetail?.attributes ?? null,
    plannedReviewAttributes,
  );
  const versionChanges = listVersionChanges(editableVersion, iosApp.version);
  const changes = [...versionChanges, ...ageRatingChanges, ...categoryChanges, ...reviewChanges];
  const manualBlockers = listVersionEditBlockers(
    editableVersion,
    appInfo,
    iosApp.version,
    changes.length > 0,
  );

  async function applyChanges(): Promise<void> {
    const versionId = await getVersionIdToEdit(client, appleApp.id, editableVersion, settings);
    const hasAppInfoChanges = ageRatingChanges.length > 0 || categoryChanges.length > 0;

    if (hasAppInfoChanges) {
      // A new version gets a new app info, so the plan's snapshot may be stale.
      const editableAppInfo = await getAppInfoSnapshot(client, appleApp.id);

      requireEditableAppInfo(editableAppInfo);

      const hasAgeRatingChanges = ageRatingChanges.length > 0;

      if (hasAgeRatingChanges) {
        await updateAgeRating(client, editableAppInfo, plannedAgeRatingAttributes);
      }

      const hasCategoryChanges = categoryChanges.length > 0;

      if (hasCategoryChanges) {
        await updateCategories(client, editableAppInfo.id, plannedCategoryAttributes);
      }
    }

    const hasReviewChanges = reviewChanges.length > 0;

    if (hasReviewChanges) {
      await saveReviewDetail(client, versionId, reviewDetail, plannedReviewAttributes);
    }
  }

  return {
    surface: submissionDetailsSurface.name,
    store: 'apple',
    changes,
    manualBlockers,
    applyChanges,
  };
}

export function parseSubmissionDetails(candidate: unknown): SubmissionDetailsSettings | null {
  const isMissing = candidate == null;

  if (isMissing) {
    return null;
  }

  const fields = requireFields(candidate, SUBMISSION_DETAILS_LABEL);
  const submissionDetails: SubmissionDetailsSettings = {};
  const hasAgeRating = fields['ageRating'] != null;

  if (hasAgeRating) {
    submissionDetails.ageRating = parseAgeRatingAnswers(fields['ageRating']);
  }

  const hasCategories = fields['categories'] != null;

  if (hasCategories) {
    submissionDetails.categories = parseAppCategories(fields['categories']);
  }

  const hasReviewContact = fields['reviewContact'] != null;

  if (hasReviewContact) {
    submissionDetails.reviewContact = parseReviewContact(fields['reviewContact']);
  }

  const hasDemoAccount = fields['demoAccount'] != null;

  if (hasDemoAccount) {
    submissionDetails.demoAccount = parseDemoAccount(fields['demoAccount']);
  }

  const hasReviewNotes = fields['reviewNotes'] != null;

  if (hasReviewNotes) {
    submissionDetails.reviewNotes = requireString(
      fields,
      'reviewNotes',
      `${SUBMISSION_DETAILS_LABEL}.reviewNotes`,
    );
  }

  return submissionDetails;
}

function parseAgeRatingAnswers(candidate: unknown): AgeRatingAnswers {
  const fields = requireFields(candidate, `${SUBMISSION_DETAILS_LABEL}.ageRating`);
  const ageRatingAnswers: AgeRatingAnswers = {};

  for (const [question, answer] of Object.entries(fields)) {
    addAgeRatingAnswer(ageRatingAnswers, question, answer);
  }

  return ageRatingAnswers;
}

function addAgeRatingAnswer(
  ageRatingAnswers: AgeRatingAnswers,
  question: string,
  answer: unknown,
): void {
  const label = `${SUBMISSION_DETAILS_LABEL}.ageRating.${question}`;
  const isYesNoQuestion = isAllowedChoice(question, AGE_RATING_YES_NO_QUESTIONS);

  if (isYesNoQuestion) {
    ageRatingAnswers[question] = requireBoolean(answer, label);

    return;
  }

  const isFrequencyQuestion = isAllowedChoice(question, AGE_RATING_FREQUENCY_QUESTIONS);

  if (isFrequencyQuestion) {
    ageRatingAnswers[question] = requireChoice(answer, AGE_RATING_FREQUENCIES, label);

    return;
  }

  switch (question) {
    case 'kidsAgeBand':
      ageRatingAnswers.kidsAgeBand = requireChoice(answer, KIDS_AGE_BANDS, label);
      break;
    case 'ageRatingOverrideV2':
      ageRatingAnswers.ageRatingOverrideV2 = requireChoice(answer, AGE_RATING_OVERRIDES, label);
      break;
    case 'koreaAgeRatingOverride':
      ageRatingAnswers.koreaAgeRatingOverride = requireChoice(
        answer,
        KOREA_AGE_RATING_OVERRIDES,
        label,
      );
      break;
    case 'developerAgeRatingInfoUrl':
      ageRatingAnswers.developerAgeRatingInfoUrl = requireWebAddress(answer, label);
      break;
    case 'gracRatingClassificationNumber':
      ageRatingAnswers.gracRatingClassificationNumber = requireString(
        { gracRatingClassificationNumber: answer },
        'gracRatingClassificationNumber',
        label,
      );
      break;
    default:
      throw new Error(`${label} is not an App Store age rating question.`);
  }
}

function parseAppCategories(candidate: unknown): AppCategorySettings {
  const label = `${SUBMISSION_DETAILS_LABEL}.categories`;
  const fields = requireFields(candidate, label);
  const appCategories: AppCategorySettings = {
    primary: requireString(fields, 'primary', `${label}.primary`),
  };
  const primarySubcategories = parseSubcategories(
    fields['primarySubcategories'],
    `${label}.primarySubcategories`,
  );
  const hasPrimarySubcategories = primarySubcategories != null;

  if (hasPrimarySubcategories) {
    appCategories.primarySubcategories = primarySubcategories;
  }

  const secondary = pickString(fields, 'secondary');
  const hasSecondary = secondary != null;

  if (hasSecondary) {
    appCategories.secondary = secondary;
  }

  const secondarySubcategories = parseSubcategories(
    fields['secondarySubcategories'],
    `${label}.secondarySubcategories`,
  );
  const hasSecondarySubcategories = secondarySubcategories != null;

  if (hasSecondarySubcategories && !hasSecondary) {
    throw new Error(`${label}.secondarySubcategories needs ${label}.secondary.`);
  }

  if (hasSecondarySubcategories) {
    appCategories.secondarySubcategories = secondarySubcategories;
  }

  return appCategories;
}

function parseSubcategories(candidate: unknown, label: string): string[] | null {
  const isMissing = candidate == null;

  if (isMissing) {
    return null;
  }

  const isCategoryList =
    Array.isArray(candidate) &&
    candidate.length <= 2 &&
    candidate.every(function isCategoryId(categoryId) {
      return typeof categoryId == 'string' && categoryId.length > 0;
    });

  if (!isCategoryList) {
    throw new Error(`${label} must list at most two category ids.`);
  }

  return candidate;
}

function parseReviewContact(candidate: unknown): ReviewContact {
  const label = `${SUBMISSION_DETAILS_LABEL}.reviewContact`;
  const fields = requireFields(candidate, label);

  return {
    firstName: requireString(fields, 'firstName', `${label}.firstName`),
    lastName: requireString(fields, 'lastName', `${label}.lastName`),
    phone: requireString(fields, 'phone', `${label}.phone`),
    email: requireString(fields, 'email', `${label}.email`),
  };
}

function parseDemoAccount(candidate: unknown): DemoAccount {
  const label = `${SUBMISSION_DETAILS_LABEL}.demoAccount`;
  const fields = requireFields(candidate, label);
  const demoAccount: DemoAccount = {
    required: requireBoolean(fields['required'], `${label}.required`),
  };
  const hasPasswordInSettings = fields['password'] != null;

  if (hasPasswordInSettings) {
    throw new Error(
      `${label}.password must not be in launch.config.ts. Set LAUNCH_APPLE_DEMO_ACCOUNT_PASSWORD or save it in the keychain.`,
    );
  }

  const name = pickString(fields, 'name');
  const hasName = name != null;

  if (demoAccount.required && !hasName) {
    throw new Error(`${label}.name is required when the demo account is required.`);
  }

  if (hasName) {
    demoAccount.name = name;
  }

  return demoAccount;
}

function requireBoolean(candidate: unknown, label: string): boolean {
  const isBoolean = typeof candidate == 'boolean';

  if (!isBoolean) {
    throw new Error(`${label} must be true or false.`);
  }

  return candidate;
}

function requireWebAddress(candidate: unknown, label: string): string {
  const isWebAddress = typeof candidate == 'string' && URL.canParse(candidate);

  if (!isWebAddress) {
    throw new Error(`${label} must be a full web address.`);
  }

  return candidate;
}

function requireChoice<Choice extends string>(
  candidate: unknown,
  allowedChoices: readonly Choice[],
  label: string,
): Choice {
  const isAllowed = isAllowedChoice(candidate, allowedChoices);

  if (!isAllowed) {
    throw new Error(`${label} must be one of: ${allowedChoices.join(', ')}.`);
  }

  return candidate;
}

function isAllowedChoice<Choice extends string>(
  candidate: unknown,
  allowedChoices: readonly Choice[],
): candidate is Choice {
  return allowedChoices.some(function isSameChoice(allowedChoice) {
    return allowedChoice == candidate;
  });
}

async function loadRequiredDemoAccountPassword(
  storeAccess: StoreAccess,
  bundleId: string,
  demoAccount: DemoAccount | undefined,
): Promise<string | null> {
  const isDemoAccountRequired = demoAccount?.required == true;

  if (!isDemoAccountRequired) {
    return null;
  }

  const demoAccountPassword = await storeAccess.loadDemoAccountPassword(bundleId);
  const hasNoDemoAccountPassword = demoAccountPassword == null;

  if (hasNoDemoAccountPassword) {
    throw new Error(
      `No demo account password for ${bundleId}. Set LAUNCH_APPLE_DEMO_ACCOUNT_PASSWORD, or save it in the keychain as apple:demo-account-password:${bundleId}.`,
    );
  }

  return demoAccountPassword;
}

function listAgeRatingAttributes(
  ageRatingAnswers: AgeRatingAnswers | undefined,
): PlannedAttribute[] {
  const hasNoAgeRating = ageRatingAnswers == null;

  if (hasNoAgeRating) {
    return [];
  }

  return Object.entries(ageRatingAnswers).flatMap(function pickPlannedAnswer([question, answer]) {
    const isUnanswered = answer == null;

    if (isUnanswered) {
      return [];
    }

    return [{ field: question, planned: answer, isSecret: false }];
  });
}

/** A declared category list manages all six slots; a slot it leaves out is cleared. */
function listCategoryAttributes(
  appCategories: AppCategorySettings | undefined,
): PlannedAttribute[] {
  const hasNoCategories = appCategories == null;

  if (hasNoCategories) {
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
function listReviewAttributes(
  submissionDetails: SubmissionDetailsSettings,
  demoAccountPassword: string | null,
): PlannedAttribute[] {
  const plannedAttributes: PlannedAttribute[] = [];
  const reviewContact = submissionDetails.reviewContact;
  const hasReviewContact = reviewContact != null;

  if (hasReviewContact) {
    plannedAttributes.push(
      { field: 'contactFirstName', planned: reviewContact.firstName, isSecret: false },
      { field: 'contactLastName', planned: reviewContact.lastName, isSecret: false },
      { field: 'contactPhone', planned: reviewContact.phone, isSecret: false },
      { field: 'contactEmail', planned: reviewContact.email, isSecret: false },
    );
  }

  const demoAccount = submissionDetails.demoAccount;
  const hasDemoAccount = demoAccount != null;

  if (hasDemoAccount) {
    plannedAttributes.push({
      field: 'demoAccountRequired',
      planned: demoAccount.required,
      isSecret: false,
    });
  }

  const isDemoAccountRequired = demoAccount?.required == true;

  if (isDemoAccountRequired) {
    plannedAttributes.push(
      { field: 'demoAccountName', planned: demoAccount?.name ?? null, isSecret: false },
      { field: 'demoAccountPassword', planned: demoAccountPassword, isSecret: true },
    );
  }

  const reviewNotes = submissionDetails.reviewNotes;
  const hasReviewNotes = reviewNotes != null;

  if (hasReviewNotes) {
    plannedAttributes.push({ field: 'notes', planned: reviewNotes, isSecret: false });
  }

  return plannedAttributes;
}

function listChangedAttributes(
  group: string,
  liveAttributes: Record<string, unknown> | null,
  plannedAttributes: readonly PlannedAttribute[],
): StoreChange[] {
  return plannedAttributes.flatMap(function compareAttribute(plannedAttribute) {
    const live = describeStoreAnswer(liveAttributes?.[plannedAttribute.field]);
    const planned = describeStoreAnswer(plannedAttribute.planned);
    const isUnchanged = live == planned;

    if (isUnchanged) {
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
  const isMissing = answer == null;

  if (isMissing) {
    return null;
  }

  return String(answer);
}

function hideSecret(secret: string | null): string | null {
  const isMissing = secret == null;

  if (isMissing) {
    return null;
  }

  return HIDDEN_SECRET;
}

export function listVersionChanges(
  editableVersion: AppleResource | null,
  version: string,
): StoreChange[] {
  const hasNoVersion = editableVersion == null;

  if (hasNoVersion) {
    return [{ field: 'appStoreVersion', live: null, planned: version }];
  }

  return [];
}

export function listVersionEditBlockers(
  editableVersion: AppleResource | null,
  appInfo: AppInfoSnapshot,
  version: string,
  hasChanges: boolean,
): ManualBlocker[] {
  const hasNoVersion = editableVersion == null;

  // ensureVersion creates the version and a new editable app info.
  if (hasNoVersion || !hasChanges) {
    return [];
  }

  const liveVersion = pickAttribute(editableVersion, 'versionString');
  const isOtherVersion = liveVersion != version;

  if (isOtherVersion) {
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

  const versionState = pickAttribute(editableVersion, 'appStoreState');
  const isVersionEditable = isAllowedChoice(versionState, EDITABLE_VERSION_STATES);

  if (!isVersionEditable || !appInfo.isEditable) {
    return [
      {
        code: 'APPLE_VERSION_LOCKED',
        store: 'apple',
        label: 'The version is locked',
        detail: `Version ${version} is ${String(versionState)}. Store details can change only while the version is being prepared or after a rejection.`,
        url: 'https://appstoreconnect.apple.com/apps',
        source: 'https://developer.apple.com/documentation/appstoreconnectapi/appstoreversionstate',
      },
    ];
  }

  return [];
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-appinfos */
export async function getAppInfoSnapshot(
  client: AppleReleaseClient,
  appId: string,
): Promise<AppInfoSnapshot> {
  const includedRelationships = ['ageRatingDeclaration', ...CATEGORY_SLOTS].join(',');
  const appInfosDocument = await client.request(
    'GET',
    `/apps/${appId}/appInfos?include=${includedRelationships}&limit=10`,
  );
  const appInfoFields = pickAppInfoFields(appInfosDocument);
  const appInfoId = pickString(appInfoFields, 'id');
  const hasNoAppInfoId = appInfoId == null;

  if (hasNoAppInfoId) {
    throw new Error('App Store Connect returned an app info without an id.');
  }

  const ageRatingDeclarationId = pickRelationshipId(appInfoFields, 'ageRatingDeclaration');
  const ageRatingDeclaration = findIncludedResource(
    appInfosDocument,
    'ageRatingDeclarations',
    ageRatingDeclarationId,
  );

  return {
    id: appInfoId,
    isEditable: isAppInfoEditable(appInfoFields),
    ageRatingDeclarationId,
    ageRatingAttributes: pickFields(ageRatingDeclaration?.['attributes']),
    categoryIds: {
      primaryCategory: pickRelationshipId(appInfoFields, 'primaryCategory'),
      primarySubcategoryOne: pickRelationshipId(appInfoFields, 'primarySubcategoryOne'),
      primarySubcategoryTwo: pickRelationshipId(appInfoFields, 'primarySubcategoryTwo'),
      secondaryCategory: pickRelationshipId(appInfoFields, 'secondaryCategory'),
      secondarySubcategoryOne: pickRelationshipId(appInfoFields, 'secondarySubcategoryOne'),
      secondarySubcategoryTwo: pickRelationshipId(appInfoFields, 'secondarySubcategoryTwo'),
    },
  };
}

/** An app can have a live app info and an editable one; the editable one is the one to change. */
function pickAppInfoFields(appInfosDocument: AppleDocument): Record<string, unknown> {
  const appInfoList: unknown = appInfosDocument.data;
  const hasAppInfoList = Array.isArray(appInfoList);

  if (!hasAppInfoList) {
    throw new Error('App Store Connect returned no app info list.');
  }

  const appInfoFieldsList = appInfoList.flatMap(function pickAppInfo(candidate: unknown) {
    const appInfoFields = pickFields(candidate);
    const isAppInfo = appInfoFields != null;

    if (isAppInfo) {
      return [appInfoFields];
    }

    return [];
  });
  const editableAppInfoFields = appInfoFieldsList.find(isAppInfoEditable);
  const hasEditableAppInfo = editableAppInfoFields != null;

  if (hasEditableAppInfo) {
    return editableAppInfoFields;
  }

  const liveAppInfoFields = appInfoFieldsList[0];
  const hasNoAppInfo = liveAppInfoFields == null;

  if (hasNoAppInfo) {
    throw new Error('App Store Connect returned no app info for this app.');
  }

  return liveAppInfoFields;
}

function isAppInfoEditable(appInfoFields: Record<string, unknown>): boolean {
  const appInfoAttributes = pickFields(appInfoFields['attributes']);

  return isAllowedChoice(appInfoAttributes?.['state'], EDITABLE_APP_INFO_STATES);
}

/** Relationship ids appear only for relationships named in the include parameter. */
function pickRelationshipId(
  resourceFields: Record<string, unknown>,
  relationshipName: string,
): string | null {
  const relationships = pickFields(resourceFields['relationships']);
  const relationship = pickFields(relationships?.[relationshipName]);
  const linkedResource = pickFields(relationship?.['data']);
  const hasNoLinkedResource = linkedResource == null;

  if (hasNoLinkedResource) {
    return null;
  }

  return pickString(linkedResource, 'id');
}

function findIncludedResource(
  document: AppleDocument,
  resourceType: string,
  resourceId: string | null,
): Record<string, unknown> | null {
  const includedList: unknown = document.included;
  const hasIncludedList = Array.isArray(includedList);

  if (!hasIncludedList) {
    return null;
  }

  const includedResource: unknown = includedList.find(function isWantedResource(
    candidate: unknown,
  ) {
    const resourceFields = pickFields(candidate);

    return resourceFields?.['type'] == resourceType && resourceFields['id'] == resourceId;
  });

  return pickFields(includedResource);
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-appstoreversions-_id_-appstorereviewdetail */
async function findReviewDetail(
  client: AppleReleaseClient,
  editableVersion: AppleResource | null,
): Promise<AppleResource | null> {
  const hasNoVersion = editableVersion == null;

  if (hasNoVersion) {
    return null;
  }

  try {
    const reviewDetailDocument = await client.request(
      'GET',
      `/appStoreVersions/${editableVersion.id}/appStoreReviewDetail`,
    );

    return pickSingleResource(reviewDetailDocument);
  } catch (error) {
    const isReviewDetailMissing = isMissingResource(error);

    if (isReviewDetailMissing) {
      return null;
    }

    throw error;
  }
}

export async function getVersionIdToEdit(
  client: AppleReleaseClient,
  appId: string,
  editableVersion: AppleResource | null,
  settings: LaunchSettings,
): Promise<string> {
  const hasVersion = editableVersion != null;

  if (hasVersion) {
    return editableVersion.id;
  }

  const iosApp = settings.ios;
  const hasNoIosApp = iosApp == null;

  if (hasNoIosApp) {
    throw new Error('launch.config.ts has no ios app.');
  }

  return client.ensureVersion(
    appId,
    iosApp.version,
    undefined,
    iosApp.releaseType ?? 'afterApproval',
  );
}

export function requireEditableAppInfo(appInfo: AppInfoSnapshot): void {
  if (!appInfo.isEditable) {
    throw new Error(
      'App Store Connect has no editable app info. Create a new version, then run launch sync again.',
    );
  }
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-ageratingdeclarations-_id_ */
async function updateAgeRating(
  client: AppleReleaseClient,
  appInfo: AppInfoSnapshot,
  plannedAttributes: readonly PlannedAttribute[],
): Promise<void> {
  const ageRatingDeclarationId = appInfo.ageRatingDeclarationId;
  const hasNoAgeRatingDeclaration = ageRatingDeclarationId == null;

  if (hasNoAgeRatingDeclaration) {
    throw new Error(`App info ${appInfo.id} has no age rating declaration.`);
  }

  await client.request('PATCH', `/ageRatingDeclarations/${ageRatingDeclarationId}`, {
    data: {
      type: 'ageRatingDeclarations',
      id: ageRatingDeclarationId,
      attributes: pickPlannedAnswers(plannedAttributes),
    },
  });
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-appinfos-_id_ */
async function updateCategories(
  client: AppleReleaseClient,
  appInfoId: string,
  plannedAttributes: readonly PlannedAttribute[],
): Promise<void> {
  const categoryRelationships = Object.fromEntries(
    plannedAttributes.map(function linkCategory(plannedAttribute) {
      return [plannedAttribute.field, { data: createCategoryLinkage(plannedAttribute.planned) }];
    }),
  );

  await client.request('PATCH', `/appInfos/${appInfoId}`, {
    data: { type: 'appInfos', id: appInfoId, relationships: categoryRelationships },
  });
}

/** A null linkage clears the category slot. */
function createCategoryLinkage(
  categoryId: string | boolean | null,
): { type: 'appCategories'; id: string } | null {
  const isCategoryId = typeof categoryId == 'string';

  if (isCategoryId) {
    return { type: 'appCategories', id: categoryId };
  }

  return null;
}

/**
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-appstorereviewdetails
 * @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-appstorereviewdetails-_id_
 */
async function saveReviewDetail(
  client: AppleReleaseClient,
  versionId: string,
  reviewDetail: AppleResource | null,
  plannedAttributes: readonly PlannedAttribute[],
): Promise<void> {
  const reviewAttributes = pickPlannedAnswers(plannedAttributes);
  const hasReviewDetail = reviewDetail != null;

  if (hasReviewDetail) {
    await client.request('PATCH', `/appStoreReviewDetails/${reviewDetail.id}`, {
      data: { type: 'appStoreReviewDetails', id: reviewDetail.id, attributes: reviewAttributes },
    });

    return;
  }

  await client.request('POST', '/appStoreReviewDetails', {
    data: {
      type: 'appStoreReviewDetails',
      attributes: reviewAttributes,
      relationships: { appStoreVersion: { data: { type: 'appStoreVersions', id: versionId } } },
    },
  });
}

function pickPlannedAnswers(
  plannedAttributes: readonly PlannedAttribute[],
): Record<string, string | boolean | null> {
  return Object.fromEntries(
    plannedAttributes.map(function pickPlannedAnswer(plannedAttribute) {
      return [plannedAttribute.field, plannedAttribute.planned];
    }),
  );
}
