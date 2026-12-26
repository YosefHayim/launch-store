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
import {
  pickFields,
  isAllowedChoice,
  pickString,
  requireChoice,
  requireFields,
  requireString,
} from '#src/unknown-fields';
import {
  findIncludedResource,
  isMissingResource,
  pickAttribute,
  pickRelationshipId,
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

  if (iosApp == null) {
    return null;
  }

  const submissionDetails = iosApp.submissionDetails;

  if (submissionDetails == null) {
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
  const manualBlockers = listVersionEditBlockers({
    editableVersion,
    appInfo,
    version: iosApp.version,
    hasChanges: changes.length > 0,
  });

  async function applyChanges(): Promise<void> {
    const versionId = await getVersionIdToEdit({
      client,
      appId: appleApp.id,
      editableVersion,
      settings,
    });
    const hasAppInfoChanges = ageRatingChanges.length > 0 || categoryChanges.length > 0;

    if (hasAppInfoChanges) {
      // A new version gets a new app info, so the plan's snapshot may be stale.
      const editableAppInfo = await getAppInfoSnapshot(client, appleApp.id);

      requireEditableAppInfo(editableAppInfo);

      if (ageRatingChanges.length > 0) {
        await updateAgeRating(client, editableAppInfo, plannedAgeRatingAttributes);
      }

      if (categoryChanges.length > 0) {
        await updateCategories(client, editableAppInfo.id, plannedCategoryAttributes);
      }
    }

    if (reviewChanges.length > 0) {
      await saveReviewDetail({
        client,
        versionId,
        reviewDetail,
        plannedAttributes: plannedReviewAttributes,
      });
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
  if (candidate == null) {
    return null;
  }

  const fields = requireFields(candidate, SUBMISSION_DETAILS_LABEL);
  const submissionDetails: SubmissionDetailsSettings = {};

  if (fields['ageRating'] != null) {
    submissionDetails.ageRating = parseAgeRatingAnswers(fields['ageRating']);
  }

  if (fields['categories'] != null) {
    submissionDetails.categories = parseAppCategories(fields['categories']);
  }

  if (fields['reviewContact'] != null) {
    submissionDetails.reviewContact = parseReviewContact(fields['reviewContact']);
  }

  if (fields['demoAccount'] != null) {
    submissionDetails.demoAccount = parseDemoAccount(fields['demoAccount']);
  }

  if (fields['reviewNotes'] != null) {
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

  if (isAllowedChoice(question, AGE_RATING_YES_NO_QUESTIONS)) {
    ageRatingAnswers[question] = requireBoolean(answer, label);

    return;
  }

  if (isAllowedChoice(question, AGE_RATING_FREQUENCY_QUESTIONS)) {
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

  if (primarySubcategories != null) {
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
  if (candidate == null) {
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

  if (fields['password'] != null) {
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
  if (typeof candidate != 'boolean') {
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

async function loadRequiredDemoAccountPassword(
  storeAccess: StoreAccess,
  bundleId: string,
  demoAccount: DemoAccount | undefined,
): Promise<string | null> {
  if (demoAccount?.required != true) {
    return null;
  }

  const demoAccountPassword = await storeAccess.loadDemoAccountPassword(bundleId);

  if (demoAccountPassword == null) {
    throw new Error(
      `No demo account password for ${bundleId}. Set LAUNCH_APPLE_DEMO_ACCOUNT_PASSWORD, or save it in the keychain as apple:demo-account-password:${bundleId}.`,
    );
  }

  return demoAccountPassword;
}

function listAgeRatingAttributes(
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
function listCategoryAttributes(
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
function listReviewAttributes(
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

function listChangedAttributes(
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
    return [{ field: 'appStoreVersion', live: null, planned: version }];
  }

  return [];
}

interface ListVersionEditBlockersOptions {
  editableVersion: AppleResource | null;
  appInfo: AppInfoSnapshot;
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

  if (appInfoId == null) {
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

  if (!Array.isArray(appInfoList)) {
    throw new Error('App Store Connect returned no app info list.');
  }

  const appInfoFieldsList = appInfoList.flatMap(function pickAppInfo(candidate: unknown) {
    const appInfoFields = pickFields(candidate);

    if (appInfoFields != null) {
      return [appInfoFields];
    }

    return [];
  });
  const editableAppInfoFields = appInfoFieldsList.find(isAppInfoEditable);

  if (editableAppInfoFields != null) {
    return editableAppInfoFields;
  }

  const liveAppInfoFields = appInfoFieldsList[0];

  if (liveAppInfoFields == null) {
    throw new Error('App Store Connect returned no app info for this app.');
  }

  return liveAppInfoFields;
}

function isAppInfoEditable(appInfoFields: Record<string, unknown>): boolean {
  const appInfoAttributes = pickFields(appInfoFields['attributes']);

  return isAllowedChoice(appInfoAttributes?.['state'], EDITABLE_APP_INFO_STATES);
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-appstoreversions-_id_-appstorereviewdetail */
async function findReviewDetail(
  client: AppleReleaseClient,
  editableVersion: AppleResource | null,
): Promise<AppleResource | null> {
  if (editableVersion == null) {
    return null;
  }

  try {
    const reviewDetailDocument = await client.request(
      'GET',
      `/appStoreVersions/${editableVersion.id}/appStoreReviewDetail`,
    );

    return pickSingleResource(reviewDetailDocument);
  } catch (error) {
    if (isMissingResource(error)) {
      return null;
    }

    throw error;
  }
}

interface GetVersionIdToEditOptions {
  client: AppleReleaseClient;
  appId: string;
  editableVersion: AppleResource | null;
  settings: LaunchSettings;
}

export async function getVersionIdToEdit({
  client,
  appId,
  editableVersion,
  settings,
}: GetVersionIdToEditOptions): Promise<string> {
  if (editableVersion != null) {
    return editableVersion.id;
  }

  const iosApp = settings.ios;

  if (iosApp == null) {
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

  if (ageRatingDeclarationId == null) {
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
  if (typeof categoryId == 'string') {
    return { type: 'appCategories', id: categoryId };
  }

  return null;
}

interface SaveReviewDetailOptions {
  client: AppleReleaseClient;
  versionId: string;
  reviewDetail: AppleResource | null;
  plannedAttributes: readonly PlannedAttribute[];
}

/**
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-appstorereviewdetails
 * @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-appstorereviewdetails-_id_
 */
async function saveReviewDetail({
  client,
  versionId,
  reviewDetail,
  plannedAttributes,
}: SaveReviewDetailOptions): Promise<void> {
  const reviewAttributes = pickPlannedAnswers(plannedAttributes);

  if (reviewDetail != null) {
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
