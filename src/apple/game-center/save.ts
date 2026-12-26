import { APPLE_API_V2, type AppleReleaseClient } from '#src/apple/client';
import { pickCreatedResource } from '#src/apple/documents';
import {
  type GameCenterResourceWrite,
  type GameCenterAttributes,
  listChangedAttributeNames,
  type PlannedGameCenterResource,
  type GameCenterLocales,
  type GameCenterLocaleFields,
  listChangedLocaleFieldNames,
} from '#src/apple/game-center/changes';
import {
  listVersionLocalizations,
  type GameCenterKind,
  findLatestVersion,
  type LiveResourcesByKey,
} from '#src/apple/game-center/live-state';

/** The id that ties the first version to its achievement or leaderboard inside one create request. */
const NEW_VERSION_LOCAL_ID = '${new-version}';

/** @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-gamecenterdetails */
export async function createGameCenterDetail(
  client: AppleReleaseClient,
  appId: string,
): Promise<string> {
  const createdDocument = await client.request('POST', '/gameCenterDetails', {
    data: {
      type: 'gameCenterDetails',
      relationships: { app: { data: { type: 'apps', id: appId } } },
    },
  });

  return pickCreatedResource(createdDocument).id;
}

/**
 * Creates a missing achievement or leaderboard, or updates a changed one and its text.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v2-gamecenterachievements-_id_
 * @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v2-gamecenterleaderboards-_id_
 */
export async function saveGameCenterResource(
  client: AppleReleaseClient,
  detailId: string,
  resourceWrite: GameCenterResourceWrite,
): Promise<void> {
  const { kind, planned, live, createsVersion } = resourceWrite;

  if (live == null) {
    await createGameCenterResource({ client, detailId, kind, planned });

    return;
  }

  const resourceId = live.resource.id;
  const changedAttributes: GameCenterAttributes = {};

  for (const attributeName of listChangedAttributeNames(planned.attributes, live.resource)) {
    const plannedAttribute = planned.attributes[attributeName];

    if (plannedAttribute != null) {
      changedAttributes[attributeName] = plannedAttribute;
    }
  }

  if (Object.keys(changedAttributes).length > 0) {
    await client.request('PATCH', `${APPLE_API_V2}/${kind.types.parent}/${resourceId}`, {
      data: { type: kind.types.parent, id: resourceId, attributes: changedAttributes },
    });
  }

  if (createsVersion) {
    const versionId = await createGameCenterVersion(client, kind, resourceId);
    const copiedLocalizations = await listVersionLocalizations(client, kind, versionId);

    await saveVersionLocalizations({
      client,
      kind,
      versionId,
      localizationsWrite: {
        plannedLocales: planned.localizations,
        liveLocalizations: copiedLocalizations,
      },
    });

    return;
  }

  const liveVersion = live.version;

  if (liveVersion != null) {
    await saveVersionLocalizations({
      client,
      kind,
      versionId: liveVersion.id,
      localizationsWrite: {
        plannedLocales: planned.localizations,
        liveLocalizations: live.localizations,
      },
    });
  }
}

interface CreateGameCenterResourceOptions {
  client: AppleReleaseClient;
  detailId: string;
  kind: GameCenterKind;
  planned: PlannedGameCenterResource;
}

/**
 * Creates the achievement or leaderboard with its first version, then the text of each locale.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v2-gamecenterachievements
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v2-gamecenterleaderboards
 */
async function createGameCenterResource({
  client,
  detailId,
  kind,
  planned,
}: CreateGameCenterResourceOptions): Promise<void> {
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

  if (firstVersion == null) {
    throw new Error(
      `App Store Connect created the Game Center ${kind.displayName} "${planned.vendorIdentifier}" without a version. Add its text in App Store Connect, then run sync again.`,
    );
  }

  await saveVersionLocalizations({
    client,
    kind,
    versionId: firstVersion.id,
    localizationsWrite: {
      plannedLocales: planned.localizations,
      liveLocalizations: new Map(),
    },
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

interface SaveVersionLocalizationsOptions {
  client: AppleReleaseClient;
  kind: GameCenterKind;
  versionId: string;
  localizationsWrite: VersionLocalizationsWrite;
}

/**
 * Creates each missing locale and updates changed text.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v2-gamecenterachievementlocalizations
 * @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v2-gamecenterachievementlocalizations-_id_
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v2-gamecenterleaderboardlocalizations
 * @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v2-gamecenterleaderboardlocalizations-_id_
 */
async function saveVersionLocalizations({
  client,
  kind,
  versionId,
  localizationsWrite,
}: SaveVersionLocalizationsOptions): Promise<void> {
  const { plannedLocales, liveLocalizations } = localizationsWrite;
  const localizationType = kind.types.localization;

  for (const [locale, plannedFields] of Object.entries(plannedLocales)) {
    const liveLocalization = liveLocalizations.get(locale) ?? null;

    if (liveLocalization == null) {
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

      if (plannedField != null) {
        changedFields[fieldName] = plannedField;
      }
    }

    if (Object.keys(changedFields).length > 0) {
      await client.request('PATCH', `${APPLE_API_V2}/${localizationType}/${liveLocalization.id}`, {
        data: { type: localizationType, id: liveLocalization.id, attributes: changedFields },
      });
    }
  }
}
