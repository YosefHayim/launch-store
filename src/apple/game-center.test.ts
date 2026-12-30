import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { createAppleReply, createTestAppleCredentials } from '#src/apple/connection/apple-api.fake';
import { AppleClient } from '#src/apple/connection/client';
import { appleGameCenterSurface } from '#src/apple/game-center/surface';
import {
  parseAppleGameCenter,
  type AppleGameCenter,
  type GameCenterAchievement,
} from '#src/apple/game-center/settings';
import type { IosAppSettings } from '#src/settings/ios-app';
import type { LaunchSettings } from '#src/settings/launch-settings';
import type { StoreAccess } from '#src/store-sync/store-surface';
import { createFakeStoreAccess } from '#src/store-sync/store-access.fake';
import { parseDocument } from '#src/unknown-fields';

interface SentAppleChange {
  route: string;
  sentDocument: unknown;
}

function createFirstWinAchievement(): GameCenterAchievement {
  return {
    referenceName: 'First win',
    points: 25,
    showBeforeEarned: true,
    repeatable: false,
    localizations: {
      'en-US': {
        name: 'First win',
        beforeEarnedDescription: 'Win one game.',
        afterEarnedDescription: 'You won your first game.',
      },
    },
  };
}

function createGameCenterSettings(gameCenter: AppleGameCenter | null): LaunchSettings {
  const iosApp: IosAppSettings = {
    name: 'Demo',
    bundleId: 'com.demo.app',
    version: '1.0.0',
    buildNumber: 1,
    scheme: 'Demo',
    projectPath: '.',
  };
  const hasGameCenter = gameCenter != null;

  if (hasGameCenter) {
    iosApp.gameCenter = gameCenter;
  }

  return { name: 'Demo', projectPath: '.', ios: iosApp };
}

function createLiveAchievementVersion(id: string, version: number, status: string): unknown {
  return { type: 'gameCenterAchievementVersions', id, attributes: { version, state: status } };
}

function createLiveAchievementLocalization(id: string, locale: string, name: string): unknown {
  return {
    type: 'gameCenterAchievementLocalizations',
    id,
    attributes: {
      locale,
      name,
      beforeEarnedDescription: 'Win one game.',
      afterEarnedDescription: 'You won your first game.',
    },
  };
}

describe('Apple Game Center', function describeAppleGameCenter() {
  let hasLiveDetail: boolean;
  let liveAchievements: unknown[];
  let liveAchievementVersions: unknown[];
  let liveAchievementLocalizations: unknown[];
  let copiedAchievementLocalizations: unknown[];
  let appleFetch: ReturnType<typeof mock.fn<typeof fetch>>;
  let storeAccess: StoreAccess;

  beforeEach(function createAppleStoreAccess() {
    hasLiveDetail = true;
    liveAchievements = [];
    liveAchievementVersions = [];
    liveAchievementLocalizations = [];
    copiedAchievementLocalizations = [];
    appleFetch = mock.fn<typeof fetch>(
      async function replyLikeAppStoreConnect(requestTarget, init) {
        const url = new URL(String(requestTarget));
        const route = `${init?.method ?? 'GET'} ${url.pathname}`;

        switch (route) {
          case 'GET /v1/apps':
            return createAppleReply({
              data: [{ type: 'apps', id: 'app-1', attributes: { bundleId: 'com.demo.app' } }],
            });
          case 'GET /v1/apps/app-1/gameCenterDetail':
            if (!hasLiveDetail) {
              return createAppleReply({ errors: [{ detail: 'Game Center is off.' }] }, 404);
            }

            return createAppleReply({
              data: { type: 'gameCenterDetails', id: 'detail-1', attributes: {} },
            });
          case 'POST /v1/gameCenterDetails':
            return createAppleReply(
              { data: { type: 'gameCenterDetails', id: 'detail-new', attributes: {} } },
              201,
            );
          case 'GET /v1/gameCenterDetails/detail-1/gameCenterAchievementsV2':
            return createAppleReply({ data: liveAchievements });
          case 'GET /v2/gameCenterAchievements/achievement-1/versions':
            return createAppleReply({ data: liveAchievementVersions });
          case 'GET /v2/gameCenterAchievementVersions/achievement-version-2/localizations':
            return createAppleReply({ data: liveAchievementLocalizations });
          case 'GET /v2/gameCenterAchievementVersions/achievement-version-new/localizations':
            return createAppleReply({ data: copiedAchievementLocalizations });
          case 'POST /v2/gameCenterAchievements':
            return createAppleReply(
              { data: { type: 'gameCenterAchievements', id: 'achievement-new', attributes: {} } },
              201,
            );
          case 'GET /v2/gameCenterAchievements/achievement-new/versions':
            return createAppleReply({
              data: [
                createLiveAchievementVersion(
                  'achievement-version-new',
                  1,
                  'PREPARE_FOR_SUBMISSION',
                ),
              ],
            });
          case 'POST /v2/gameCenterAchievementVersions':
            return createAppleReply(
              {
                data: {
                  type: 'gameCenterAchievementVersions',
                  id: 'achievement-version-new',
                  attributes: {},
                },
              },
              201,
            );
          case 'PATCH /v2/gameCenterAchievements/achievement-1':
            return createAppleReply({
              data: { type: 'gameCenterAchievements', id: 'achievement-1', attributes: {} },
            });
          case 'POST /v2/gameCenterAchievementLocalizations':
            return createAppleReply(
              {
                data: {
                  type: 'gameCenterAchievementLocalizations',
                  id: 'localization-new',
                  attributes: {},
                },
              },
              201,
            );
          case 'PATCH /v2/gameCenterAchievementLocalizations/localization-english':
          case 'PATCH /v2/gameCenterAchievementLocalizations/localization-copied':
            return createAppleReply({
              data: { type: 'gameCenterAchievementLocalizations', id: 'patched', attributes: {} },
            });
          case 'POST /v2/gameCenterLeaderboards':
            return createAppleReply(
              { data: { type: 'gameCenterLeaderboards', id: 'leaderboard-new', attributes: {} } },
              201,
            );
          case 'GET /v2/gameCenterLeaderboards/leaderboard-new/versions':
            return createAppleReply({
              data: [
                {
                  type: 'gameCenterLeaderboardVersions',
                  id: 'leaderboard-version-new',
                  attributes: { version: 1, state: 'PREPARE_FOR_SUBMISSION' },
                },
              ],
            });
          case 'POST /v2/gameCenterLeaderboardLocalizations':
            return createAppleReply(
              {
                data: {
                  type: 'gameCenterLeaderboardLocalizations',
                  id: 'leaderboard-localization-new',
                  attributes: {},
                },
              },
              201,
            );
          default:
            return createAppleReply({ errors: [{ detail: `Unexpected ${route}` }] }, 404);
        }
      },
    );
    storeAccess = createFakeStoreAccess({
      appleClient: new AppleClient(createTestAppleCredentials(), {
        fetchImpl: appleFetch,
        maxRetries: 0,
      }),
    });
  });

  afterEach(function resetMocks() {
    mock.reset();
  });

  function listSentChanges(): SentAppleChange[] {
    const sentChanges: SentAppleChange[] = [];

    for (const call of appleFetch.mock.calls) {
      const [requestTarget, init] = call.arguments;
      const method = init?.method ?? 'GET';
      const isRead = method == 'GET';

      if (isRead) {
        continue;
      }

      const url = new URL(String(requestTarget));
      let sentDocument: unknown = null;
      const sentDocumentString = init?.body;
      const hasSentDocument = sentDocumentString != null;

      if (hasSentDocument) {
        sentDocument = parseDocument(String(sentDocumentString), 'sent document');
      }

      sentChanges.push({ route: `${method} ${url.pathname}`, sentDocument });
    }

    return sentChanges;
  }

  function useLiveFirstWin(latestVersionStatus: string): void {
    liveAchievements = [
      {
        type: 'gameCenterAchievements',
        id: 'achievement-1',
        attributes: {
          vendorIdentifier: 'first-win',
          referenceName: 'First win',
          points: 10,
          showBeforeEarned: true,
          repeatable: false,
          archived: false,
        },
      },
    ];
    liveAchievementVersions = [
      createLiveAchievementVersion('achievement-version-1', 1, 'REPLACED_WITH_NEW_VERSION'),
      createLiveAchievementVersion('achievement-version-2', 2, latestVersionStatus),
    ];
    liveAchievementLocalizations = [
      createLiveAchievementLocalization('localization-english', 'en-US', 'First game won'),
    ];
  }

  it('skips the surface when launch.config.ts has no Game Center', async function skipUndeclaredGameCenter() {
    const surfacePlan = await appleGameCenterSurface.planChanges(
      createGameCenterSettings(null),
      storeAccess,
    );

    assert.equal(surfacePlan, null);
    assert.equal(appleFetch.mock.callCount(), 0);
  });

  it('turns Game Center on and creates an achievement and a leaderboard with their text', async function createMissingGameCenter() {
    hasLiveDetail = false;

    const surfacePlan = await appleGameCenterSurface.planChanges(
      createGameCenterSettings({
        achievements: { 'first-win': createFirstWinAchievement() },
        leaderboards: {
          'high-score': {
            referenceName: 'High score',
            defaultFormatter: 'INTEGER',
            submissionType: 'BEST_SCORE',
            scoreSortType: 'DESC',
            localizations: { 'en-US': { name: 'High score', formatterSuffix: ' points' } },
          },
        },
      }),
      storeAccess,
    );

    assert.ok(surfacePlan != null);
    assert.deepEqual(surfacePlan.manualBlockers, []);
    assert.deepEqual(surfacePlan.changes, [
      { field: 'enabled', live: null, planned: 'true' },
      { field: 'achievements.first-win.referenceName', live: null, planned: 'First win' },
      { field: 'achievements.first-win.points', live: null, planned: '25' },
      { field: 'achievements.first-win.showBeforeEarned', live: null, planned: 'true' },
      { field: 'achievements.first-win.repeatable', live: null, planned: 'false' },
      {
        field: 'achievements.first-win.localizations.en-US.name',
        live: null,
        planned: 'First win',
      },
      {
        field: 'achievements.first-win.localizations.en-US.beforeEarnedDescription',
        live: null,
        planned: 'Win one game.',
      },
      {
        field: 'achievements.first-win.localizations.en-US.afterEarnedDescription',
        live: null,
        planned: 'You won your first game.',
      },
      { field: 'leaderboards.high-score.referenceName', live: null, planned: 'High score' },
      { field: 'leaderboards.high-score.defaultFormatter', live: null, planned: 'INTEGER' },
      { field: 'leaderboards.high-score.submissionType', live: null, planned: 'BEST_SCORE' },
      { field: 'leaderboards.high-score.scoreSortType', live: null, planned: 'DESC' },
      {
        field: 'leaderboards.high-score.localizations.en-US.name',
        live: null,
        planned: 'High score',
      },
      {
        field: 'leaderboards.high-score.localizations.en-US.formatterSuffix',
        live: null,
        planned: ' points',
      },
    ]);

    await surfacePlan.applyChanges();

    const newDetailLink = { data: { type: 'gameCenterDetails', id: 'detail-new' } };

    assert.deepEqual(listSentChanges(), [
      {
        route: 'POST /v1/gameCenterDetails',
        sentDocument: {
          data: {
            type: 'gameCenterDetails',
            relationships: { app: { data: { type: 'apps', id: 'app-1' } } },
          },
        },
      },
      {
        route: 'POST /v2/gameCenterAchievements',
        sentDocument: {
          data: {
            type: 'gameCenterAchievements',
            attributes: {
              vendorIdentifier: 'first-win',
              referenceName: 'First win',
              points: 25,
              showBeforeEarned: true,
              repeatable: false,
            },
            relationships: {
              gameCenterDetail: newDetailLink,
              versions: { data: [{ type: 'gameCenterAchievementVersions', id: '${new-version}' }] },
            },
          },
          included: [{ type: 'gameCenterAchievementVersions', id: '${new-version}' }],
        },
      },
      {
        route: 'POST /v2/gameCenterAchievementLocalizations',
        sentDocument: {
          data: {
            type: 'gameCenterAchievementLocalizations',
            attributes: {
              locale: 'en-US',
              name: 'First win',
              beforeEarnedDescription: 'Win one game.',
              afterEarnedDescription: 'You won your first game.',
            },
            relationships: {
              version: {
                data: { type: 'gameCenterAchievementVersions', id: 'achievement-version-new' },
              },
            },
          },
        },
      },
      {
        route: 'POST /v2/gameCenterLeaderboards',
        sentDocument: {
          data: {
            type: 'gameCenterLeaderboards',
            attributes: {
              vendorIdentifier: 'high-score',
              referenceName: 'High score',
              defaultFormatter: 'INTEGER',
              submissionType: 'BEST_SCORE',
              scoreSortType: 'DESC',
            },
            relationships: {
              gameCenterDetail: newDetailLink,
              versions: { data: [{ type: 'gameCenterLeaderboardVersions', id: '${new-version}' }] },
            },
          },
          included: [{ type: 'gameCenterLeaderboardVersions', id: '${new-version}' }],
        },
      },
      {
        route: 'POST /v2/gameCenterLeaderboardLocalizations',
        sentDocument: {
          data: {
            type: 'gameCenterLeaderboardLocalizations',
            attributes: { locale: 'en-US', name: 'High score', formatterSuffix: ' points' },
            relationships: {
              version: {
                data: { type: 'gameCenterLeaderboardVersions', id: 'leaderboard-version-new' },
              },
            },
          },
        },
      },
    ]);
  });

  it('updates changed fields and text on the newest version while it is being prepared', async function updateEditableAchievement() {
    useLiveFirstWin('PREPARE_FOR_SUBMISSION');

    const surfacePlan = await appleGameCenterSurface.planChanges(
      createGameCenterSettings({ achievements: { 'first-win': createFirstWinAchievement() } }),
      storeAccess,
    );

    assert.ok(surfacePlan != null);
    assert.deepEqual(surfacePlan.changes, [
      { field: 'achievements.first-win.points', live: '10', planned: '25' },
      {
        field: 'achievements.first-win.localizations.en-US.name',
        live: 'First game won',
        planned: 'First win',
      },
    ]);

    await surfacePlan.applyChanges();

    assert.deepEqual(listSentChanges(), [
      {
        route: 'PATCH /v2/gameCenterAchievements/achievement-1',
        sentDocument: {
          data: { type: 'gameCenterAchievements', id: 'achievement-1', attributes: { points: 25 } },
        },
      },
      {
        route: 'PATCH /v2/gameCenterAchievementLocalizations/localization-english',
        sentDocument: {
          data: {
            type: 'gameCenterAchievementLocalizations',
            id: 'localization-english',
            attributes: { name: 'First win' },
          },
        },
      },
    ]);
  });

  it('starts a new version when the newest one is live', async function createVersionAfterLive() {
    useLiveFirstWin('LIVE');
    copiedAchievementLocalizations = [
      createLiveAchievementLocalization('localization-copied', 'en-US', 'First game won'),
    ];
    const firstWin = createFirstWinAchievement();
    firstWin.points = 10;
    firstWin.localizations['fr-FR'] = {
      name: 'Première victoire',
      beforeEarnedDescription: 'Gagnez une partie.',
      afterEarnedDescription: 'Vous avez gagné votre première partie.',
    };

    const surfacePlan = await appleGameCenterSurface.planChanges(
      createGameCenterSettings({ achievements: { 'first-win': firstWin } }),
      storeAccess,
    );

    assert.ok(surfacePlan != null);

    await surfacePlan.applyChanges();

    assert.deepEqual(listSentChanges(), [
      {
        route: 'POST /v2/gameCenterAchievementVersions',
        sentDocument: {
          data: {
            type: 'gameCenterAchievementVersions',
            relationships: {
              achievement: { data: { type: 'gameCenterAchievements', id: 'achievement-1' } },
            },
          },
        },
      },
      {
        route: 'PATCH /v2/gameCenterAchievementLocalizations/localization-copied',
        sentDocument: {
          data: {
            type: 'gameCenterAchievementLocalizations',
            id: 'localization-copied',
            attributes: { name: 'First win' },
          },
        },
      },
      {
        route: 'POST /v2/gameCenterAchievementLocalizations',
        sentDocument: {
          data: {
            type: 'gameCenterAchievementLocalizations',
            attributes: {
              locale: 'fr-FR',
              name: 'Première victoire',
              beforeEarnedDescription: 'Gagnez une partie.',
              afterEarnedDescription: 'Vous avez gagné votre première partie.',
            },
            relationships: {
              version: {
                data: { type: 'gameCenterAchievementVersions', id: 'achievement-version-new' },
              },
            },
          },
        },
      },
    ]);
  });

  it('leaves out an achievement whose text Apple is reviewing', async function leaveOutLockedAchievement() {
    useLiveFirstWin('WAITING_FOR_REVIEW');

    const surfacePlan = await appleGameCenterSurface.planChanges(
      createGameCenterSettings({ achievements: { 'first-win': createFirstWinAchievement() } }),
      storeAccess,
    );

    assert.ok(surfacePlan != null);

    const [blocker] = surfacePlan.manualBlockers;

    assert.equal(blocker?.code, 'APPLE_GAME_CENTER_LOCKED');
    assert.equal(blocker?.leavesOut, 'item');
    assert.ok(blocker?.detail.startsWith('Its version is WAITING_FOR_REVIEW.'));
    assert.deepEqual(surfacePlan.changes, []);

    await surfacePlan.applyChanges();

    assert.deepEqual(listSentChanges(), []);
  });

  it('leaves out an archived achievement', async function leaveOutArchivedAchievement() {
    useLiveFirstWin('PREPARE_FOR_SUBMISSION');
    const archivedAchievement = {
      type: 'gameCenterAchievements',
      id: 'achievement-1',
      attributes: { vendorIdentifier: 'first-win', archived: true },
    };
    liveAchievements = [archivedAchievement];

    const surfacePlan = await appleGameCenterSurface.planChanges(
      createGameCenterSettings({ achievements: { 'first-win': createFirstWinAchievement() } }),
      storeAccess,
    );

    assert.ok(surfacePlan != null);
    assert.equal(surfacePlan.manualBlockers[0]?.code, 'APPLE_GAME_CENTER_ARCHIVED');
    assert.equal(surfacePlan.manualBlockers[0]?.leavesOut, 'item');

    await surfacePlan.applyChanges();

    assert.deepEqual(listSentChanges(), []);
  });

  it('rejects a bad formatter, bad points, unknown fields, and empty lists', function rejectBadGameCenter() {
    assert.throws(
      function parseUnknownFormatter() {
        return parseAppleGameCenter({
          leaderboards: {
            'high-score': {
              referenceName: 'High score',
              defaultFormatter: 'PERCENT',
              submissionType: 'BEST_SCORE',
              scoreSortType: 'DESC',
              localizations: { 'en-US': { name: 'High score' } },
            },
          },
        });
      },
      // Matches the formatter choice error.
      /ios\.gameCenter\.leaderboards\.high-score\.defaultFormatter must be one of: INTEGER/,
    );
    assert.throws(
      function parseZeroPoints() {
        return parseAppleGameCenter({
          achievements: { 'first-win': { ...createFirstWinAchievement(), points: 0 } },
        });
      },
      // Matches the points error.
      /first-win\.points must be a whole number above 0/,
    );
    assert.throws(
      function parseUnknownField() {
        return parseAppleGameCenter({ achievements: {}, challenges: {} });
      },
      // Matches the unknown field error that names the field.
      /ios\.gameCenter has unknown fields: challenges/,
    );
    assert.throws(
      function parseEmptyLocales() {
        return parseAppleGameCenter({
          achievements: { 'first-win': { ...createFirstWinAchievement(), localizations: {} } },
        });
      },
      // Matches the empty locale list error.
      /first-win\.localizations must have at least one locale/,
    );
    assert.throws(
      function parseEmptyGameCenter() {
        return parseAppleGameCenter({});
      },
      // Matches the error for a Game Center with nothing in it.
      /ios\.gameCenter must have achievements or leaderboards/,
    );
  });
});
