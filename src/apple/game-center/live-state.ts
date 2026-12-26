import { APPLE_API_V2, isMissingResource, type AppleReleaseClient } from '#src/apple/client';
import {
  pickAttribute,
  pickNextPageUrl,
  pickResources,
  pickSingleResource,
  type AppleResource,
} from '#src/apple/documents';
import type { GAME_CENTER_FIELDS } from '#src/apple/game-center/settings';

/** The App Store Connect resource types of one kind: the parent, its versions, and their text. */
interface GameCenterResourceTypes {
  parent: 'gameCenterAchievements' | 'gameCenterLeaderboards';
  version: 'gameCenterAchievementVersions' | 'gameCenterLeaderboardVersions';
  localization: 'gameCenterAchievementLocalizations' | 'gameCenterLeaderboardLocalizations';
}

/** Achievements or leaderboards: where they sit in the settings and in App Store Connect. */
export interface GameCenterKind {
  settingsKey: (typeof GAME_CENTER_FIELDS)[number];
  displayName: 'achievement' | 'leaderboard';
  types: GameCenterResourceTypes;
  versionRelationship: 'achievement' | 'leaderboard';
  detailRelationship: 'gameCenterAchievementsV2' | 'gameCenterLeaderboardsV2';
}

/** Live resources keyed by vendor identifier or by locale. */
export type LiveResourcesByKey = Map<string, AppleResource>;

/** What App Store Connect has now for one achievement or leaderboard. */
export interface LiveGameCenterResource {
  resource: AppleResource;
  version: AppleResource | null;
  localizations: LiveResourcesByKey;
}

/**
 * The Game Center settings of the app, or null when Game Center is off.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-gamecenterdetail
 */
export async function findGameCenterDetail(
  client: AppleReleaseClient,
  appId: string,
): Promise<AppleResource | null> {
  try {
    const detailDocument = await client.request('GET', `/apps/${appId}/gameCenterDetail`);

    return pickSingleResource(detailDocument);
  } catch (error) {
    if (isMissingResource(error)) {
      return null;
    }

    throw error;
  }
}

/**
 * Every achievement or leaderboard of the app, keyed by vendor identifier.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-gamecenterdetails-_id_-gamecenterachievementsv2
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-gamecenterdetails-_id_-gamecenterleaderboardsv2
 */
export async function listLiveResources(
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

      if (vendorIdentifier != null) {
        liveResources.set(vendorIdentifier, liveResource);
      }
    }

    pageUrl = pickNextPageUrl(pageDocument);
  }

  return liveResources;
}

export async function getLiveGameCenterResource(
  client: AppleReleaseClient,
  kind: GameCenterKind,
  resource: AppleResource,
): Promise<LiveGameCenterResource> {
  const version = await findLatestVersion(client, kind, resource.id);
  let localizations: LiveResourcesByKey = new Map();

  if (version != null) {
    localizations = await listVersionLocalizations(client, kind, version.id);
  }

  return { resource, version, localizations };
}

/** The version number of a live version, or 0 when Apple sent none. */
function pickVersionNumber(liveVersion: AppleResource): number {
  const versionNumber = liveVersion.attributes?.['version'];

  if (typeof versionNumber != 'number') {
    return 0;
  }

  return versionNumber;
}

/**
 * The newest version of one achievement or leaderboard, or null when it has none.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v2-gamecenterachievements-_id_-versions
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v2-gamecenterleaderboards-_id_-versions
 */
export async function findLatestVersion(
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
export async function listVersionLocalizations(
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

    if (locale != null) {
      liveLocalizations.set(locale, liveLocalization);
    }
  }

  return liveLocalizations;
}
