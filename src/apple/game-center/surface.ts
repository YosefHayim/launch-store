// Game Center achievements and leaderboards that launch keeps in line with ios.gameCenter in
// launch.config.ts. Each one is keyed by its vendor identifier. launch turns Game Center on for
// the app when it is off, creates a missing achievement or leaderboard with its first version,
// and sets its name and descriptions per locale. Text belongs to a version: launch edits the
// version still being prepared or rejected, starts a new version once the latest one is live,
// and leaves out one that Apple is reviewing, as a manual step. launch never deletes or archives anything, and images,
// groups, sets, challenges, recurrence, and the review submission stay in App Store Connect.

import { findApp } from '#src/apple/apps';
import type { ManualBlocker } from '#src/preflight/manual-blockers';
import type { LaunchSettings } from '#src/settings/launch-settings';
import type {
  StoreAccess,
  StoreChange,
  StoreSurface,
  SurfacePlan,
} from '#src/store-sync/store-surface';
import {
  type GameCenterKind,
  findGameCenterDetail,
  type LiveResourcesByKey,
  listLiveResources,
  type LiveGameCenterResource,
  getLiveGameCenterResource,
} from '#src/apple/game-center/live-state';
import {
  type GameCenterResourceWrite,
  planResourceWrite,
  type PlannedGameCenterResource,
  type GameCenterLocales,
  type GameCenterLocaleFields,
} from '#src/apple/game-center/changes';
import { createGameCenterDetail, saveGameCenterResource } from '#src/apple/game-center/save';
import type { AppleGameCenter } from '#src/apple/game-center/settings';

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
  const app = await findApp(client, iosApp.bundleId);
  const liveDetail = await findGameCenterDetail(client, app.id);
  const changes: StoreChange[] = [];
  const manualBlockers: ManualBlocker[] = [];
  const resourceWrites: GameCenterResourceWrite[] = [];

  if (liveDetail == null) {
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

      if (liveResource != null) {
        // biome-ignore lint/performance/noAwaitInLoops: one resource at a time keeps a failure easy to trace.
        live = await getLiveGameCenterResource(client, kind, liveResource);
      }

      const resourceWrite = planResourceWrite({ kind, planned, live, changes, manualBlockers });

      if (resourceWrite != null) {
        resourceWrites.push(resourceWrite);
      }
    }
  }

  async function applyChanges(): Promise<void> {
    let detailId: string;

    if (liveDetail != null) {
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
    manualBlockers,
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

      if (description != null) {
        localeFields['description'] = description;
      }

      if (formatterSuffix != null) {
        localeFields['formatterSuffix'] = formatterSuffix;
      }

      if (formatterSuffixSingular != null) {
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
