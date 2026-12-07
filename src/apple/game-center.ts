// Game Center achievements and leaderboards that launch keeps in line with ios.gameCenter in
// launch.config.ts. Each one is keyed by its vendor identifier. launch turns Game Center on for
// the app when it is off, creates a missing achievement or leaderboard with its first version,
// and sets its name and descriptions per locale. Text belongs to a version: launch edits the
// version still being prepared or rejected, starts a new version once the latest one is live,
// and stops while Apple is reviewing one. launch never deletes or archives anything, and images,
// groups, sets, challenges, recurrence, and the review submission stay in App Store Connect.

import {
  APPLE_API_V2,
  isMissingResource,
  pickAttribute,
  pickCreatedResource,
  pickNextPageUrl,
  pickResources,
  pickSingleResource,
  type AppleReleaseClient,
  type AppleResource,
} from '#src/apple/client';
import type { LaunchSettings } from '#src/settings/launch-settings';
import type {
  StoreAccess,
  StoreChange,
  StoreSurface,
  SurfacePlan,
} from '#src/store-sync/store-surface';
import {
  requireChoice,
  requireFields,
  requireKnownFields,
  requireString,
  requireStringFields,
} from '#src/unknown-fields';

const APPLE_GAME_CENTER_LABEL = 'ios.gameCenter';

const GAME_CENTER_FIELDS = ['achievements', 'leaderboards'] as const;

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

/**
 * The version states in which the text can still change.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/gamecenterversionstate
 */
const EDITABLE_VERSION_STATES = ['PREPARE_FOR_SUBMISSION', 'DEVELOPER_REJECTED', 'REJECTED'];

/** The version states after which changed text needs a new version. */
const RELEASED_VERSION_STATES = ['LIVE', 'REPLACED_WITH_NEW_VERSION'];

/** The id that ties the first version to its achievement or leaderboard inside one create request. */
const NEW_VERSION_LOCAL_ID = '${new-version}';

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

/** The App Store Connect resource types of one kind: the parent, its versions, and their text. */
interface GameCenterResourceTypes {
  parent: 'gameCenterAchievements' | 'gameCenterLeaderboards';
  version: 'gameCenterAchievementVersions' | 'gameCenterLeaderboardVersions';
  localization: 'gameCenterAchievementLocalizations' | 'gameCenterLeaderboardLocalizations';
}

/** Achievements or leaderboards: where they sit in the settings and in App Store Connect. */
interface GameCenterKind {
  settingsKey: (typeof GAME_CENTER_FIELDS)[number];
  displayName: 'achievement' | 'leaderboard';
  types: GameCenterResourceTypes;
  versionRelationship: 'achievement' | 'leaderboard';
  detailRelationship: 'gameCenterAchievementsV2' | 'gameCenterLeaderboardsV2';
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/post-v2-gamecenterachievements */
const ACHIEVEMENT_KIND: GameCenterKind = {
  settingsKey: 'achievements',
  displayName: 'achievement',
  types: {
    parent: 'gameCenterAchievements',
    version: 'gameCenterAchievementVersions',
    localization: 'gameCenterAchievementLocalizations',
  },
  versionRelationship: 'achievement',
  detailRelationship: 'gameCenterAchievementsV2',
};

/** @see https://developer.apple.com/documentation/appstoreconnectapi/post-v2-gamecenterleaderboards */
const LEADERBOARD_KIND: GameCenterKind = {
  settingsKey: 'leaderboards',
  displayName: 'leaderboard',
  types: {
    parent: 'gameCenterLeaderboards',
    version: 'gameCenterLeaderboardVersions',
    localization: 'gameCenterLeaderboardLocalizations',
  },
  versionRelationship: 'leaderboard',
  detailRelationship: 'gameCenterLeaderboardsV2',
};

type GameCenterAttribute = string | number | boolean;

type GameCenterAttributes = Record<string, GameCenterAttribute>;

/** The text fields of one locale, keyed by their App Store Connect names. */
type GameCenterLocaleFields = Record<string, string>;

type GameCenterLocales = Record<string, GameCenterLocaleFields>;

/** Live resources keyed by vendor identifier or by locale. */
type LiveResourcesByKey = Map<string, AppleResource>;

/** One achievement or leaderboard from the settings, in App Store Connect field names. */
interface PlannedGameCenterResource {
  vendorIdentifier: string;
  attributes: GameCenterAttributes;
  localizations: GameCenterLocales;
}

/** What App Store Connect has now for one achievement or leaderboard. */
interface LiveGameCenterResource {
  resource: AppleResource;
  version: AppleResource | null;
  localizations: LiveResourcesByKey;
}

/** One achievement or leaderboard to create or update. */
interface GameCenterResourceWrite {
  kind: GameCenterKind;
  planned: PlannedGameCenterResource;
  live: LiveGameCenterResource | null;
  createsVersion: boolean;
}

export function parseAppleGameCenter(candidate: unknown): AppleGameCenter | null {
  const isMissing = candidate == null;

  if (isMissing) {
    return null;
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
  const isBoolean = typeof plannedSwitch == 'boolean';

  if (!isBoolean) {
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

  const hasNoLocales = Object.keys(localizations).length == 0;

  if (hasNoLocales) {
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
    const hasNoName = name == null;

    if (hasNoName) {
      throw new Error(`${localeLabel}.name is required.`);
    }

    const localization: GameCenterLeaderboardLocalization = { name };
    const hasDescription = description != null;

    if (hasDescription) {
      localization.description = description;
    }

    const hasFormatterSuffix = formatterSuffix != null;

    if (hasFormatterSuffix) {
      localization.formatterSuffix = formatterSuffix;
    }

    const hasFormatterSuffixSingular = formatterSuffixSingular != null;

    if (hasFormatterSuffixSingular) {
      localization.formatterSuffixSingular = formatterSuffixSingular;
    }

    localizations[locale] = localization;
  }

  const hasNoLocales = Object.keys(localizations).length == 0;

  if (hasNoLocales) {
    throw new Error(`${label} must have at least one locale.`);
  }

  return localizations;
}

export const appleGameCenterSurface: StoreSurface = {
  name: 'Game Center',
  store: 'apple',
  planChanges: planAppleGameCenter,
};

async function planAppleGameCenter(
  settings: LaunchSettings,
  storeAccess: StoreAccess,
): Promise<SurfacePlan | null> {
  const iosApp = settings.ios;
  const plannedGameCenter = iosApp?.gameCenter;
  const hasNoPlannedGameCenter = iosApp == null || plannedGameCenter == null;

  if (hasNoPlannedGameCenter) {
    return null;
  }

  const client = await storeAccess.getAppleClient();
  const app = await client.findApp(iosApp.bundleId);
  const liveDetail = await findGameCenterDetail(client, app.id);
  const changes: StoreChange[] = [];
  const resourceWrites: GameCenterResourceWrite[] = [];
  const isGameCenterOff = liveDetail == null;

  if (isGameCenterOff) {
    changes.push({ field: 'enabled', live: null, planned: 'true' });
  }

  const plannedKinds = [
    { kind: ACHIEVEMENT_KIND, plannedResources: listPlannedAchievements(plannedGameCenter) },
    { kind: LEADERBOARD_KIND, plannedResources: listPlannedLeaderboards(plannedGameCenter) },
  ];

  for (const { kind, plannedResources } of plannedKinds) {
    let liveResources: LiveResourcesByKey = new Map();
    const hasLiveDetail = liveDetail != null;

    if (hasLiveDetail && plannedResources.length > 0) {
      // biome-ignore lint/performance/noAwaitInLoops: one kind at a time keeps a failure easy to trace.
      liveResources = await listLiveResources(client, liveDetail.id, kind);
    }

    for (const planned of plannedResources) {
      const liveResource = liveResources.get(planned.vendorIdentifier) ?? null;
      let live: LiveGameCenterResource | null = null;
      const hasLiveResource = liveResource != null;

      if (hasLiveResource) {
        // biome-ignore lint/performance/noAwaitInLoops: one resource at a time keeps a failure easy to trace.
        live = await getLiveGameCenterResource(client, kind, liveResource);
      }

      const resourceWrite = planResourceWrite(kind, planned, live, changes);
      const hasResourceWrite = resourceWrite != null;

      if (hasResourceWrite) {
        resourceWrites.push(resourceWrite);
      }
    }
  }

  async function applyChanges(): Promise<void> {
    let detailId: string;
    const hasLiveDetail = liveDetail != null;

    if (hasLiveDetail) {
      detailId = liveDetail.id;
    } else {
      detailId = await createGameCenterDetail(client, app.id);
    }

    for (const resourceWrite of resourceWrites) {
      // biome-ignore lint/performance/noAwaitInLoops: one resource at a time keeps a failure easy to trace.
      await saveGameCenterResource(client, detailId, resourceWrite);
    }
  }

  return {
    surface: appleGameCenterSurface.name,
    store: appleGameCenterSurface.store,
    changes,
    manualBlockers: [],
    applyChanges,
  };
}

function listPlannedAchievements(plannedGameCenter: AppleGameCenter): PlannedGameCenterResource[] {
  const plannedResources: PlannedGameCenterResource[] = [];

  for (const [vendorIdentifier, achievement] of Object.entries(
    plannedGameCenter.achievements ?? {},
  )) {
    const localizations: GameCenterLocales = {};

    for (const [locale, localization] of Object.entries(achievement.localizations)) {
      localizations[locale] = {
        name: localization.name,
        beforeEarnedDescription: localization.beforeEarnedDescription,
        afterEarnedDescription: localization.afterEarnedDescription,
      };
    }

    plannedResources.push({
      vendorIdentifier,
      attributes: {
        referenceName: achievement.referenceName,
        points: achievement.points,
        showBeforeEarned: achievement.showBeforeEarned,
        repeatable: achievement.repeatable,
      },
      localizations,
    });
  }

  return plannedResources;
}

function listPlannedLeaderboards(plannedGameCenter: AppleGameCenter): PlannedGameCenterResource[] {
  const plannedResources: PlannedGameCenterResource[] = [];

  for (const [vendorIdentifier, leaderboard] of Object.entries(
    plannedGameCenter.leaderboards ?? {},
  )) {
    const localizations: GameCenterLocales = {};

    for (const [locale, localization] of Object.entries(leaderboard.localizations)) {
      const localeFields: GameCenterLocaleFields = { name: localization.name };
      const { description, formatterSuffix, formatterSuffixSingular } = localization;
      const hasDescription = description != null;

      if (hasDescription) {
        localeFields['description'] = description;
      }

      const hasFormatterSuffix = formatterSuffix != null;

      if (hasFormatterSuffix) {
        localeFields['formatterSuffix'] = formatterSuffix;
      }

      const hasFormatterSuffixSingular = formatterSuffixSingular != null;

      if (hasFormatterSuffixSingular) {
        localeFields['formatterSuffixSingular'] = formatterSuffixSingular;
      }

      localizations[locale] = localeFields;
    }

    plannedResources.push({
      vendorIdentifier,
      attributes: {
        referenceName: leaderboard.referenceName,
        defaultFormatter: leaderboard.defaultFormatter,
        submissionType: leaderboard.submissionType,
        scoreSortType: leaderboard.scoreSortType,
      },
      localizations,
    });
  }

  return plannedResources;
}

/**
 * Adds the changes of one achievement or leaderboard to the plan and returns its write, or null
 * when nothing changed. It stops the plan when the text must change while Apple reviews it.
 */
function planResourceWrite(
  kind: GameCenterKind,
  planned: PlannedGameCenterResource,
  live: LiveGameCenterResource | null,
  changes: StoreChange[],
): GameCenterResourceWrite | null {
  const resourceLabel = `${kind.settingsKey}.${planned.vendorIdentifier}`;
  const isArchived = live?.resource.attributes?.['archived'] == true;

  if (isArchived) {
    throw new Error(
      `The Game Center ${kind.displayName} "${planned.vendorIdentifier}" is archived. Unarchive it in App Store Connect or remove it from ${APPLE_GAME_CENTER_LABEL}, then run sync again.`,
    );
  }

  const attributeChanges = listChangedAttributeNames(
    planned.attributes,
    live?.resource ?? null,
  ).map(function createAttributeChange(attributeName) {
    return {
      field: `${resourceLabel}.${attributeName}`,
      live: pickLiveAttribute(live?.resource ?? null, attributeName),
      planned: String(planned.attributes[attributeName]),
    };
  });
  const localizationChanges: StoreChange[] = [];

  for (const [locale, plannedFields] of Object.entries(planned.localizations)) {
    const liveLocalization = live?.localizations.get(locale) ?? null;

    for (const fieldName of listChangedLocaleFieldNames(plannedFields, liveLocalization)) {
      localizationChanges.push({
        field: `${resourceLabel}.localizations.${locale}.${fieldName}`,
        live: pickAttribute(liveLocalization, fieldName),
        planned: String(plannedFields[fieldName]),
      });
    }
  }

  const hasNoChanges = attributeChanges.length == 0 && localizationChanges.length == 0;

  if (hasNoChanges) {
    return null;
  }

  const liveVersionStatus = pickAttribute(live?.version, 'state');
  const isReleasedVersion =
    live?.version == null ||
    RELEASED_VERSION_STATES.some(function isLiveVersionState(releasedStatus) {
      return releasedStatus == liveVersionStatus;
    });
  const canEditVersion = EDITABLE_VERSION_STATES.some(function isLiveVersionState(editableStatus) {
    return editableStatus == liveVersionStatus;
  });
  const needsVersionChange = live != null && localizationChanges.length > 0;
  const isLockedVersion = needsVersionChange && !canEditVersion && !isReleasedVersion;

  if (isLockedVersion) {
    throw new Error(
      `The Game Center ${kind.displayName} "${planned.vendorIdentifier}" has a version that is ${String(liveVersionStatus)}. Wait until Apple finishes its review, then run sync again.`,
    );
  }

  changes.push(...attributeChanges, ...localizationChanges);

  return { kind, planned, live, createsVersion: needsVersionChange && isReleasedVersion };
}

/** A live attribute as the text a plan shows, or null when it is missing. */
function pickLiveAttribute(
  liveResource: AppleResource | null,
  attributeName: string,
): string | null {
  const liveAttribute = liveResource?.attributes?.[attributeName];
  const isShownAttribute =
    typeof liveAttribute == 'string' ||
    typeof liveAttribute == 'number' ||
    typeof liveAttribute == 'boolean';

  if (!isShownAttribute) {
    return null;
  }

  return String(liveAttribute);
}

function listChangedAttributeNames(
  plannedAttributes: GameCenterAttributes,
  liveResource: AppleResource | null,
): string[] {
  return Object.keys(plannedAttributes).filter(function isChangedAttribute(attributeName) {
    return (
      String(plannedAttributes[attributeName]) != pickLiveAttribute(liveResource, attributeName)
    );
  });
}

function listChangedLocaleFieldNames(
  plannedFields: GameCenterLocaleFields,
  liveLocalization: AppleResource | null,
): string[] {
  return Object.keys(plannedFields).filter(function isChangedLocaleField(fieldName) {
    return plannedFields[fieldName] != pickAttribute(liveLocalization, fieldName);
  });
}

/**
 * The Game Center settings of the app, or null when Game Center is off.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-gamecenterdetail
 */
async function findGameCenterDetail(
  client: AppleReleaseClient,
  appId: string,
): Promise<AppleResource | null> {
  try {
    const detailDocument = await client.request('GET', `/apps/${appId}/gameCenterDetail`);

    return pickSingleResource(detailDocument);
  } catch (error) {
    const isMissing = isMissingResource(error);

    if (isMissing) {
      return null;
    }

    throw error;
  }
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-gamecenterdetails */
async function createGameCenterDetail(client: AppleReleaseClient, appId: string): Promise<string> {
  const createdDocument = await client.request('POST', '/gameCenterDetails', {
    data: {
      type: 'gameCenterDetails',
      relationships: { app: { data: { type: 'apps', id: appId } } },
    },
  });

  return pickCreatedResource(createdDocument).id;
}

/**
 * Every achievement or leaderboard of the app, keyed by vendor identifier.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-gamecenterdetails-_id_-gamecenterachievementsv2
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-gamecenterdetails-_id_-gamecenterleaderboardsv2
 */
async function listLiveResources(
  client: AppleReleaseClient,
  detailId: string,
  kind: GameCenterKind,
): Promise<LiveResourcesByKey> {
  const liveResources: LiveResourcesByKey = new Map();
  let pageUrl: string | null =
    `/gameCenterDetails/${detailId}/${kind.detailRelationship}?limit=200`;

  while (pageUrl != null) {
    // biome-ignore lint/performance/noAwaitInLoops: each page of results names the next one.
    const pageDocument = await client.request('GET', pageUrl);

    for (const liveResource of pickResources(pageDocument)) {
      const vendorIdentifier = pickAttribute(liveResource, 'vendorIdentifier');
      const hasVendorIdentifier = vendorIdentifier != null;

      if (hasVendorIdentifier) {
        liveResources.set(vendorIdentifier, liveResource);
      }
    }

    pageUrl = pickNextPageUrl(pageDocument);
  }

  return liveResources;
}

async function getLiveGameCenterResource(
  client: AppleReleaseClient,
  kind: GameCenterKind,
  resource: AppleResource,
): Promise<LiveGameCenterResource> {
  const version = await findLatestVersion(client, kind, resource.id);
  let localizations: LiveResourcesByKey = new Map();
  const hasVersion = version != null;

  if (hasVersion) {
    localizations = await listVersionLocalizations(client, kind, version.id);
  }

  return { resource, version, localizations };
}

/** The version number of a live version, or 0 when Apple sent none. */
function pickVersionNumber(liveVersion: AppleResource): number {
  const versionNumber = liveVersion.attributes?.['version'];
  const isNumber = typeof versionNumber == 'number';

  if (!isNumber) {
    return 0;
  }

  return versionNumber;
}

/**
 * The newest version of one achievement or leaderboard, or null when it has none.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v2-gamecenterachievements-_id_-versions
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v2-gamecenterleaderboards-_id_-versions
 */
async function findLatestVersion(
  client: AppleReleaseClient,
  kind: GameCenterKind,
  resourceId: string,
): Promise<AppleResource | null> {
  const versionsDocument = await client.request(
    'GET',
    `${APPLE_API_V2}/${kind.types.parent}/${resourceId}/versions?limit=200`,
  );
  let latestVersion: AppleResource | null = null;

  for (const liveVersion of pickResources(versionsDocument)) {
    const isNewer =
      latestVersion == null || pickVersionNumber(liveVersion) > pickVersionNumber(latestVersion);

    if (isNewer) {
      latestVersion = liveVersion;
    }
  }

  return latestVersion;
}

/**
 * The text of one version, keyed by locale.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v2-gamecenterachievementversions-_id_-localizations
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v2-gamecenterleaderboardversions-_id_-localizations
 */
async function listVersionLocalizations(
  client: AppleReleaseClient,
  kind: GameCenterKind,
  versionId: string,
): Promise<LiveResourcesByKey> {
  const localizationsDocument = await client.request(
    'GET',
    `${APPLE_API_V2}/${kind.types.version}/${versionId}/localizations?limit=200`,
  );
  const liveLocalizations: LiveResourcesByKey = new Map();

  for (const liveLocalization of pickResources(localizationsDocument)) {
    const locale = pickAttribute(liveLocalization, 'locale');
    const hasLocale = locale != null;

    if (hasLocale) {
      liveLocalizations.set(locale, liveLocalization);
    }
  }

  return liveLocalizations;
}

/**
 * Creates a missing achievement or leaderboard, or updates a changed one and its text.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v2-gamecenterachievements-_id_
 * @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v2-gamecenterleaderboards-_id_
 */
async function saveGameCenterResource(
  client: AppleReleaseClient,
  detailId: string,
  resourceWrite: GameCenterResourceWrite,
): Promise<void> {
  const { kind, planned, live, createsVersion } = resourceWrite;
  const isNewResource = live == null;

  if (isNewResource) {
    await createGameCenterResource(client, detailId, kind, planned);

    return;
  }

  const resourceId = live.resource.id;
  const changedAttributes: GameCenterAttributes = {};

  for (const attributeName of listChangedAttributeNames(planned.attributes, live.resource)) {
    const plannedAttribute = planned.attributes[attributeName];
    const hasPlannedAttribute = plannedAttribute != null;

    if (hasPlannedAttribute) {
      changedAttributes[attributeName] = plannedAttribute;
    }
  }

  const hasChangedAttributes = Object.keys(changedAttributes).length > 0;

  if (hasChangedAttributes) {
    await client.request('PATCH', `${APPLE_API_V2}/${kind.types.parent}/${resourceId}`, {
      data: { type: kind.types.parent, id: resourceId, attributes: changedAttributes },
    });
  }

  if (createsVersion) {
    const versionId = await createGameCenterVersion(client, kind, resourceId);
    const copiedLocalizations = await listVersionLocalizations(client, kind, versionId);

    await saveVersionLocalizations(client, kind, versionId, {
      plannedLocales: planned.localizations,
      liveLocalizations: copiedLocalizations,
    });

    return;
  }

  const liveVersion = live.version;
  const hasLiveVersion = liveVersion != null;

  if (hasLiveVersion) {
    await saveVersionLocalizations(client, kind, liveVersion.id, {
      plannedLocales: planned.localizations,
      liveLocalizations: live.localizations,
    });
  }
}

/**
 * Creates the achievement or leaderboard with its first version, then the text of each locale.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v2-gamecenterachievements
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v2-gamecenterleaderboards
 */
async function createGameCenterResource(
  client: AppleReleaseClient,
  detailId: string,
  kind: GameCenterKind,
  planned: PlannedGameCenterResource,
): Promise<void> {
  const createdDocument = await client.request('POST', `${APPLE_API_V2}/${kind.types.parent}`, {
    data: {
      type: kind.types.parent,
      attributes: { vendorIdentifier: planned.vendorIdentifier, ...planned.attributes },
      relationships: {
        gameCenterDetail: { data: { type: 'gameCenterDetails', id: detailId } },
        versions: { data: [{ type: kind.types.version, id: NEW_VERSION_LOCAL_ID }] },
      },
    },
    included: [{ type: kind.types.version, id: NEW_VERSION_LOCAL_ID }],
  });
  const resourceId = pickCreatedResource(createdDocument).id;
  const firstVersion = await findLatestVersion(client, kind, resourceId);
  const hasNoFirstVersion = firstVersion == null;

  if (hasNoFirstVersion) {
    throw new Error(
      `App Store Connect created the Game Center ${kind.displayName} "${planned.vendorIdentifier}" without a version. Add its text in App Store Connect, then run sync again.`,
    );
  }

  await saveVersionLocalizations(client, kind, firstVersion.id, {
    plannedLocales: planned.localizations,
    liveLocalizations: new Map(),
  });
}

/**
 * Starts a new version after the latest one went live, and returns its id.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v2-gamecenterachievementversions
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v2-gamecenterleaderboardversions
 */
async function createGameCenterVersion(
  client: AppleReleaseClient,
  kind: GameCenterKind,
  resourceId: string,
): Promise<string> {
  const createdDocument = await client.request('POST', `${APPLE_API_V2}/${kind.types.version}`, {
    data: {
      type: kind.types.version,
      relationships: {
        [kind.versionRelationship]: { data: { type: kind.types.parent, id: resourceId } },
      },
    },
  });

  return pickCreatedResource(createdDocument).id;
}

/** The planned text of each locale and the text the version has now. */
interface VersionLocalizationsWrite {
  plannedLocales: GameCenterLocales;
  liveLocalizations: LiveResourcesByKey;
}

/**
 * Creates each missing locale and updates changed text.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v2-gamecenterachievementlocalizations
 * @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v2-gamecenterachievementlocalizations-_id_
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v2-gamecenterleaderboardlocalizations
 * @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v2-gamecenterleaderboardlocalizations-_id_
 */
async function saveVersionLocalizations(
  client: AppleReleaseClient,
  kind: GameCenterKind,
  versionId: string,
  localizationsWrite: VersionLocalizationsWrite,
): Promise<void> {
  const { plannedLocales, liveLocalizations } = localizationsWrite;
  const localizationType = kind.types.localization;

  for (const [locale, plannedFields] of Object.entries(plannedLocales)) {
    const liveLocalization = liveLocalizations.get(locale) ?? null;
    const hasLiveLocalization = liveLocalization != null;

    if (!hasLiveLocalization) {
      // biome-ignore lint/performance/noAwaitInLoops: one locale at a time keeps a failure easy to trace.
      await client.request('POST', `${APPLE_API_V2}/${localizationType}`, {
        data: {
          type: localizationType,
          attributes: { locale, ...plannedFields },
          relationships: { version: { data: { type: kind.types.version, id: versionId } } },
        },
      });

      continue;
    }

    const changedFields: GameCenterLocaleFields = {};

    for (const fieldName of listChangedLocaleFieldNames(plannedFields, liveLocalization)) {
      const plannedField = plannedFields[fieldName];
      const hasPlannedField = plannedField != null;

      if (hasPlannedField) {
        changedFields[fieldName] = plannedField;
      }
    }

    const hasChangedFields = Object.keys(changedFields).length > 0;

    if (hasChangedFields) {
      await client.request('PATCH', `${APPLE_API_V2}/${localizationType}/${liveLocalization.id}`, {
        data: { type: localizationType, id: liveLocalization.id, attributes: changedFields },
      });
    }
  }
}
