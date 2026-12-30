import {
  requireChoice,
  requireFields,
  requireKnownFields,
  requireString,
  requireStringFields,
} from '#src/unknown-fields';

export const APPLE_GAME_CENTER_LABEL = 'ios.gameCenter';

export const GAME_CENTER_FIELDS = ['achievements', 'leaderboards'] as const;

const ACHIEVEMENT_FIELDS = [
  'referenceName',
  'points',
  'showBeforeEarned',
  'repeatable',
  'localizations',
] as const;

const ACHIEVEMENT_LOCALIZATION_FIELDS = [
  'name',
  'beforeEarnedDescription',
  'afterEarnedDescription',
] as const;

const LEADERBOARD_FIELDS = [
  'referenceName',
  'defaultFormatter',
  'submissionType',
  'scoreSortType',
  'localizations',
] as const;

const LEADERBOARD_LOCALIZATION_FIELDS = [
  'name',
  'description',
  'formatterSuffix',
  'formatterSuffixSingular',
] as const;

/** @see https://developer.apple.com/documentation/appstoreconnectapi/gamecenterleaderboardformatter */
const LEADERBOARD_FORMATTERS = [
  'INTEGER',
  'DECIMAL_POINT_1_PLACE',
  'DECIMAL_POINT_2_PLACE',
  'DECIMAL_POINT_3_PLACE',
  'ELAPSED_TIME_CENTISECOND',
  'ELAPSED_TIME_MINUTE',
  'ELAPSED_TIME_SECOND',
  'MONEY_POUND_DECIMAL',
  'MONEY_POUND',
  'MONEY_DOLLAR_DECIMAL',
  'MONEY_DOLLAR',
  'MONEY_EURO_DECIMAL',
  'MONEY_EURO',
  'MONEY_FRANC_DECIMAL',
  'MONEY_FRANC',
  'MONEY_KRONER_DECIMAL',
  'MONEY_KRONER',
  'MONEY_YEN',
] as const;

const SUBMISSION_TYPES = ['BEST_SCORE', 'MOST_RECENT_SCORE'] as const;

const SCORE_SORT_TYPES = ['ASC', 'DESC'] as const;

export type GameCenterLeaderboardFormatter = (typeof LEADERBOARD_FORMATTERS)[number];

export type GameCenterSubmissionType = (typeof SUBMISSION_TYPES)[number];

export type GameCenterScoreSortType = (typeof SCORE_SORT_TYPES)[number];

/** The achievement text in one locale. */
export interface GameCenterAchievementLocalization {
  name: string;
  beforeEarnedDescription: string;
  afterEarnedDescription: string;
}

export interface GameCenterAchievement {
  referenceName: string;
  points: number;
  showBeforeEarned: boolean;
  repeatable: boolean;
  localizations: Record<string, GameCenterAchievementLocalization>;
}

/** The leaderboard text in one locale. */
export interface GameCenterLeaderboardLocalization {
  name: string;
  description?: string;
  formatterSuffix?: string;
  formatterSuffixSingular?: string;
}

export interface GameCenterLeaderboard {
  referenceName: string;
  defaultFormatter: GameCenterLeaderboardFormatter;
  submissionType: GameCenterSubmissionType;
  scoreSortType: GameCenterScoreSortType;
  localizations: Record<string, GameCenterLeaderboardLocalization>;
}

/** Achievements and leaderboards, each keyed by its vendor identifier. */
export interface AppleGameCenter {
  achievements?: Record<string, GameCenterAchievement>;
  leaderboards?: Record<string, GameCenterLeaderboard>;
}

export function parseAppleGameCenter(candidate: unknown): AppleGameCenter | undefined {
  if (candidate == null) {
    return undefined;
  }

  const fields = requireKnownFields(candidate, GAME_CENTER_FIELDS, APPLE_GAME_CENTER_LABEL);
  const gameCenter: AppleGameCenter = {};
  const hasAchievements = fields['achievements'] != null;

  if (hasAchievements) {
    gameCenter.achievements = parseAchievements(
      fields['achievements'],
      `${APPLE_GAME_CENTER_LABEL}.achievements`,
    );
  }

  const hasLeaderboards = fields['leaderboards'] != null;

  if (hasLeaderboards) {
    gameCenter.leaderboards = parseLeaderboards(
      fields['leaderboards'],
      `${APPLE_GAME_CENTER_LABEL}.leaderboards`,
    );
  }

  const hasNothingPlanned = !hasAchievements && !hasLeaderboards;

  if (hasNothingPlanned) {
    throw new Error(`${APPLE_GAME_CENTER_LABEL} must have achievements or leaderboards.`);
  }

  return gameCenter;
}

function parseAchievements(
  candidate: unknown,
  label: string,
): Record<string, GameCenterAchievement> {
  const fields = requireFields(candidate, label);
  const achievements: Record<string, GameCenterAchievement> = {};

  for (const [vendorIdentifier, achievementCandidate] of Object.entries(fields)) {
    const achievementLabel = `${label}.${vendorIdentifier}`;
    const achievementFields = requireKnownFields(
      achievementCandidate,
      ACHIEVEMENT_FIELDS,
      achievementLabel,
    );
    const points = achievementFields['points'];
    const isPositiveWholeNumber = Number.isInteger(points) && Number(points) > 0;

    if (!isPositiveWholeNumber) {
      throw new Error(`${achievementLabel}.points must be a whole number above 0.`);
    }

    achievements[vendorIdentifier] = {
      referenceName: requireString(
        achievementFields,
        'referenceName',
        `${achievementLabel}.referenceName`,
      ),
      points: Number(points),
      showBeforeEarned: requireTrueOrFalse(
        achievementFields,
        'showBeforeEarned',
        `${achievementLabel}.showBeforeEarned`,
      ),
      repeatable: requireTrueOrFalse(
        achievementFields,
        'repeatable',
        `${achievementLabel}.repeatable`,
      ),
      localizations: parseAchievementLocalizations(
        achievementFields['localizations'],
        `${achievementLabel}.localizations`,
      ),
    };
  }

  return achievements;
}

function requireTrueOrFalse(fields: Record<string, unknown>, name: string, label: string): boolean {
  const plannedSwitch = fields[name];

  if (typeof plannedSwitch != 'boolean') {
    throw new Error(`${label} must be true or false.`);
  }

  return plannedSwitch;
}

function parseAchievementLocalizations(
  candidate: unknown,
  label: string,
): Record<string, GameCenterAchievementLocalization> {
  const fields = requireFields(candidate, label);
  const localizations: Record<string, GameCenterAchievementLocalization> = {};

  for (const [locale, localizationCandidate] of Object.entries(fields)) {
    const localeLabel = `${label}.${locale}`;
    const localizationFields = requireKnownFields(
      localizationCandidate,
      ACHIEVEMENT_LOCALIZATION_FIELDS,
      localeLabel,
    );

    localizations[locale] = {
      name: requireString(localizationFields, 'name', `${localeLabel}.name`),
      beforeEarnedDescription: requireString(
        localizationFields,
        'beforeEarnedDescription',
        `${localeLabel}.beforeEarnedDescription`,
      ),
      afterEarnedDescription: requireString(
        localizationFields,
        'afterEarnedDescription',
        `${localeLabel}.afterEarnedDescription`,
      ),
    };
  }

  if (Object.keys(localizations).length == 0) {
    throw new Error(`${label} must have at least one locale.`);
  }

  return localizations;
}

function parseLeaderboards(
  candidate: unknown,
  label: string,
): Record<string, GameCenterLeaderboard> {
  const fields = requireFields(candidate, label);
  const leaderboards: Record<string, GameCenterLeaderboard> = {};

  for (const [vendorIdentifier, leaderboardCandidate] of Object.entries(fields)) {
    const leaderboardLabel = `${label}.${vendorIdentifier}`;
    const leaderboardFields = requireKnownFields(
      leaderboardCandidate,
      LEADERBOARD_FIELDS,
      leaderboardLabel,
    );

    leaderboards[vendorIdentifier] = {
      referenceName: requireString(
        leaderboardFields,
        'referenceName',
        `${leaderboardLabel}.referenceName`,
      ),
      defaultFormatter: requireChoice(
        leaderboardFields['defaultFormatter'],
        LEADERBOARD_FORMATTERS,
        `${leaderboardLabel}.defaultFormatter`,
      ),
      submissionType: requireChoice(
        leaderboardFields['submissionType'],
        SUBMISSION_TYPES,
        `${leaderboardLabel}.submissionType`,
      ),
      scoreSortType: requireChoice(
        leaderboardFields['scoreSortType'],
        SCORE_SORT_TYPES,
        `${leaderboardLabel}.scoreSortType`,
      ),
      localizations: parseLeaderboardLocalizations(
        leaderboardFields['localizations'],
        `${leaderboardLabel}.localizations`,
      ),
    };
  }

  return leaderboards;
}

function parseLeaderboardLocalizations(
  candidate: unknown,
  label: string,
): Record<string, GameCenterLeaderboardLocalization> {
  const fields = requireFields(candidate, label);
  const localizations: Record<string, GameCenterLeaderboardLocalization> = {};

  for (const [locale, localizationCandidate] of Object.entries(fields)) {
    const localeLabel = `${label}.${locale}`;
    const localizationFields = requireStringFields(
      localizationCandidate,
      LEADERBOARD_LOCALIZATION_FIELDS,
      localeLabel,
    );
    const { name, description, formatterSuffix, formatterSuffixSingular } = localizationFields;

    if (name == null) {
      throw new Error(`${localeLabel}.name is required.`);
    }

    const localization: GameCenterLeaderboardLocalization = { name };

    if (description != null) {
      localization.description = description;
    }

    if (formatterSuffix != null) {
      localization.formatterSuffix = formatterSuffix;
    }

    if (formatterSuffixSingular != null) {
      localization.formatterSuffixSingular = formatterSuffixSingular;
    }

    localizations[locale] = localization;
  }

  if (Object.keys(localizations).length == 0) {
    throw new Error(`${label} must have at least one locale.`);
  }

  return localizations;
}
