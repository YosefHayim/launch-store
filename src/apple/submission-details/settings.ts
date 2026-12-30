import {
  isAllowedChoice,
  pickString,
  requireChoice,
  requireFields,
  requireKnownFields,
  requireString,
} from '#src/unknown-fields';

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

const SUBMISSION_DETAILS_LABEL = 'ios.submissionDetails';

export type AgeRatingYesNoQuestion = (typeof AGE_RATING_YES_NO_QUESTIONS)[number];

export type AgeRatingFrequencyQuestion = (typeof AGE_RATING_FREQUENCY_QUESTIONS)[number];

export type AgeRatingFrequency = (typeof AGE_RATING_FREQUENCIES)[number];

export type KidsAgeBand = (typeof KIDS_AGE_BANDS)[number];

export type AgeRatingOverride = (typeof AGE_RATING_OVERRIDES)[number];

export type KoreaAgeRatingOverride = (typeof KOREA_AGE_RATING_OVERRIDES)[number];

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

export function parseSubmissionDetails(candidate: unknown): SubmissionDetailsSettings | undefined {
  if (candidate == null) {
    return undefined;
  }

  const fields = requireKnownFields(
    candidate,
    ['ageRating', 'categories', 'reviewContact', 'demoAccount', 'reviewNotes'],
    SUBMISSION_DETAILS_LABEL,
  );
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
  const fields = requireKnownFields(
    candidate,
    ['primary', 'primarySubcategories', 'secondary', 'secondarySubcategories'],
    label,
  );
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
  const isSecondaryWritten = fields['secondary'] != null;

  if (isSecondaryWritten && !hasSecondary) {
    throw new Error(`${label}.secondary must be a category id, such as LIFESTYLE.`);
  }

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
  const fields = requireKnownFields(candidate, ['firstName', 'lastName', 'phone', 'email'], label);

  return {
    firstName: requireString(fields, 'firstName', `${label}.firstName`),
    lastName: requireString(fields, 'lastName', `${label}.lastName`),
    phone: requireString(fields, 'phone', `${label}.phone`),
    email: requireString(fields, 'email', `${label}.email`),
  };
}

function parseDemoAccount(candidate: unknown): DemoAccount {
  const label = `${SUBMISSION_DETAILS_LABEL}.demoAccount`;
  const writtenFields = requireFields(candidate, label);

  if (writtenFields['password'] != null) {
    throw new Error(
      `${label}.password must not be in launch.config.ts. Set LAUNCH_APPLE_DEMO_ACCOUNT_PASSWORD or save it in the keychain.`,
    );
  }

  const fields = requireKnownFields(candidate, ['required', 'name'], label);
  const demoAccount: DemoAccount = {
    required: requireBoolean(fields['required'], `${label}.required`),
  };
  const name = pickString(fields, 'name');
  const hasName = name != null;
  const isNameWritten = fields['name'] != null;

  if (isNameWritten && !hasName) {
    throw new Error(`${label}.name must be text.`);
  }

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
