import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { createAppleReply, createTestAppleCredentials } from '#src/apple/connection/apple-api.fake';
import { appleAppClipSurface } from '#src/apple/app-clips/surface';
import { parseAppleAppClip, type AppleAppClip } from '#src/apple/app-clips/settings';
import { AppleClient } from '#src/apple/connection/client';
import type { IosAppSettings } from '#src/settings/ios-app';
import type { LaunchSettings } from '#src/settings/launch-settings';
import type { StoreAccess } from '#src/store-sync/store-surface';
import { createFakeStoreAccess } from '#src/store-sync/store-access.fake';
import { approveLaunchPlan } from '#src/store-sync/store-sync';
import { parseDocument } from '#src/unknown-fields';

interface SentAppleChange {
  route: string;
  sentDocument: unknown;
}

function createCoffeeAppClip(): AppleAppClip {
  return {
    action: 'OPEN',
    localizations: { 'en-US': { subtitle: 'Order a coffee in seconds.' } },
  };
}

function createAppClipSettings(appClip: AppleAppClip | null): LaunchSettings {
  const iosApp: IosAppSettings = {
    name: 'Demo',
    bundleId: 'com.demo.app',
    version: '1.0.0',
    buildNumber: 1,
    scheme: 'Demo',
    projectPath: '.',
  };
  const hasAppClip = appClip != null;

  if (hasAppClip) {
    iosApp.appClip = appClip;
  }

  return { name: 'Demo', projectPath: '.', ios: iosApp };
}

describe('Apple App Clip card', function describeAppleAppClip() {
  let liveAppClips: unknown[];
  let liveVersionStatus: string;
  let liveExperience: unknown;
  let liveLocalizations: unknown[];
  let appleFetch: ReturnType<typeof mock.fn<typeof fetch>>;
  let storeAccess: StoreAccess;

  beforeEach(function createAppleStoreAccess() {
    liveAppClips = [
      { type: 'appClips', id: 'clip-1', attributes: { bundleId: 'com.demo.app.Clip' } },
    ];
    liveVersionStatus = 'PREPARE_FOR_SUBMISSION';
    liveExperience = null;
    liveLocalizations = [];
    appleFetch = mock.fn<typeof fetch>(
      async function replyLikeAppStoreConnect(requestTarget, init) {
        const url = new URL(String(requestTarget));
        const route = `${init?.method ?? 'GET'} ${url.pathname}`;

        switch (route) {
          case 'GET /v1/apps':
            return createAppleReply({
              data: [{ type: 'apps', id: 'app-1', attributes: { bundleId: 'com.demo.app' } }],
            });
          case 'GET /v1/apps/app-1/appClips':
            return createAppleReply({ data: liveAppClips });
          case 'GET /v1/apps/app-1/appStoreVersions':
            return createAppleReply({
              data: [
                {
                  type: 'appStoreVersions',
                  id: 'version-1',
                  attributes: { versionString: '1.0.0', appStoreState: liveVersionStatus },
                },
              ],
            });
          case 'GET /v1/appStoreVersions/version-1/appClipDefaultExperience':
            return createAppleReply({ data: liveExperience });
          case 'GET /v1/appClipDefaultExperiences/experience-live/appClipDefaultExperienceLocalizations':
            return createAppleReply({ data: liveLocalizations });
          case 'POST /v1/appClipDefaultExperiences':
            return createAppleReply(
              { data: { type: 'appClipDefaultExperiences', id: 'experience-new', attributes: {} } },
              201,
            );
          case 'PATCH /v1/appClipDefaultExperiences/experience-live':
            return createAppleReply({
              data: { type: 'appClipDefaultExperiences', id: 'experience-live', attributes: {} },
            });
          case 'POST /v1/appClipDefaultExperienceLocalizations':
            return createAppleReply(
              {
                data: {
                  type: 'appClipDefaultExperienceLocalizations',
                  id: 'localization-new',
                  attributes: {},
                },
              },
              201,
            );
          case 'PATCH /v1/appClipDefaultExperienceLocalizations/localization-english':
            return createAppleReply({
              data: {
                type: 'appClipDefaultExperienceLocalizations',
                id: 'localization-english',
                attributes: {},
              },
            });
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

  it('skips the surface when launch.config.ts has no App Clip', async function skipUndeclaredAppClip() {
    const surfacePlan = await appleAppClipSurface.planChanges(
      createAppClipSettings(null),
      storeAccess,
    );

    assert.equal(surfacePlan, null);
    assert.equal(appleFetch.mock.callCount(), 0);
  });

  it('creates the card for the version with every locale', async function createMissingCard() {
    const coffeeAppClip = createCoffeeAppClip();
    coffeeAppClip.localizations['fr-FR'] = { subtitle: 'Commandez un café en quelques secondes.' };

    const surfacePlan = await appleAppClipSurface.planChanges(
      createAppClipSettings(coffeeAppClip),
      storeAccess,
    );

    assert.ok(surfacePlan != null);
    assert.deepEqual(surfacePlan.manualBlockers, []);
    assert.deepEqual(surfacePlan.changes, [
      { field: 'action', live: null, planned: 'OPEN' },
      { field: 'localizations.en-US.subtitle', live: null, planned: 'Order a coffee in seconds.' },
      {
        field: 'localizations.fr-FR.subtitle',
        live: null,
        planned: 'Commandez un café en quelques secondes.',
      },
    ]);

    await surfacePlan.applyChanges();

    const newExperienceLink = {
      data: { type: 'appClipDefaultExperiences', id: 'experience-new' },
    };

    assert.deepEqual(listSentChanges(), [
      {
        route: 'POST /v1/appClipDefaultExperiences',
        sentDocument: {
          data: {
            type: 'appClipDefaultExperiences',
            attributes: { action: 'OPEN' },
            relationships: {
              appClip: { data: { type: 'appClips', id: 'clip-1' } },
              releaseWithAppStoreVersion: { data: { type: 'appStoreVersions', id: 'version-1' } },
            },
          },
        },
      },
      {
        route: 'POST /v1/appClipDefaultExperienceLocalizations',
        sentDocument: {
          data: {
            type: 'appClipDefaultExperienceLocalizations',
            attributes: { locale: 'en-US', subtitle: 'Order a coffee in seconds.' },
            relationships: { appClipDefaultExperience: newExperienceLink },
          },
        },
      },
      {
        route: 'POST /v1/appClipDefaultExperienceLocalizations',
        sentDocument: {
          data: {
            type: 'appClipDefaultExperienceLocalizations',
            attributes: { locale: 'fr-FR', subtitle: 'Commandez un café en quelques secondes.' },
            relationships: { appClipDefaultExperience: newExperienceLink },
          },
        },
      },
    ]);
  });

  it('updates a changed action and subtitle and keeps unchanged ones', async function updateChangedCard() {
    liveVersionStatus = 'REJECTED';
    liveExperience = {
      type: 'appClipDefaultExperiences',
      id: 'experience-live',
      attributes: { action: 'VIEW' },
    };
    liveLocalizations = [
      {
        type: 'appClipDefaultExperienceLocalizations',
        id: 'localization-english',
        attributes: { locale: 'en-US', subtitle: 'Order coffee.' },
      },
      {
        type: 'appClipDefaultExperienceLocalizations',
        id: 'localization-german',
        attributes: { locale: 'de-DE', subtitle: 'Kaffee bestellen.' },
      },
    ];
    const coffeeAppClip = createCoffeeAppClip();
    coffeeAppClip.localizations['de-DE'] = { subtitle: 'Kaffee bestellen.' };

    const surfacePlan = await appleAppClipSurface.planChanges(
      createAppClipSettings(coffeeAppClip),
      storeAccess,
    );

    assert.ok(surfacePlan != null);
    assert.deepEqual(surfacePlan.changes, [
      { field: 'action', live: 'VIEW', planned: 'OPEN' },
      {
        field: 'localizations.en-US.subtitle',
        live: 'Order coffee.',
        planned: 'Order a coffee in seconds.',
      },
    ]);

    await surfacePlan.applyChanges();

    assert.deepEqual(listSentChanges(), [
      {
        route: 'PATCH /v1/appClipDefaultExperiences/experience-live',
        sentDocument: {
          data: {
            type: 'appClipDefaultExperiences',
            id: 'experience-live',
            attributes: { action: 'OPEN' },
          },
        },
      },
      {
        route: 'PATCH /v1/appClipDefaultExperienceLocalizations/localization-english',
        sentDocument: {
          data: {
            type: 'appClipDefaultExperienceLocalizations',
            id: 'localization-english',
            attributes: { subtitle: 'Order a coffee in seconds.' },
          },
        },
      },
    ]);
  });

  it('shows a card on a version in review as a manual step that leaves out the area', async function reportLockedVersion() {
    liveVersionStatus = 'WAITING_FOR_REVIEW';

    const surfacePlan = await appleAppClipSurface.planChanges(
      createAppClipSettings(createCoffeeAppClip()),
      storeAccess,
    );
    const [blocker] = surfacePlan?.manualBlockers ?? [];

    assert.equal(blocker?.code, 'APPLE_VERSION_LOCKED');
    assert.equal(blocker?.leavesOut, 'area');
  });

  it('never plans the card onto another open version', async function refuseOtherVersion() {
    const settings = createAppClipSettings(createCoffeeAppClip());

    assert.ok(settings.ios != null);
    settings.ios.version = '1.3.0';

    const surfacePlan = await appleAppClipSurface.planChanges(settings, storeAccess);

    assert.ok(surfacePlan != null);
    assert.equal(surfacePlan.manualBlockers[0]?.code, 'APPLE_VERSION_MISMATCH');
    await assert.rejects(approveLaunchPlan([surfacePlan], { yes: true }), {
      message: 'Resolve the manual blockers first: App Clip.',
    });
  });

  it('stops the plan when the App Clip is missing', async function rejectMissingAppClip() {
    liveAppClips = [];

    await assert.rejects(
      appleAppClipSurface.planChanges(createAppClipSettings(createCoffeeAppClip()), storeAccess),
      // Matches the message that asks for a build that contains the App Clip.
      /Upload a build that contains the App Clip/,
    );
    assert.deepEqual(listSentChanges(), []);
  });

  it('rejects an unknown action, unknown fields, and an empty locale list', function rejectBadAppClip() {
    assert.throws(
      function parseUnknownAction() {
        return parseAppleAppClip({ action: 'BUY', localizations: { 'en-US': { subtitle: 'Hi' } } });
      },
      // Matches the action choice error.
      /ios\.appClip\.action must be one of: OPEN, VIEW, PLAY/,
    );
    assert.throws(
      function parseUnknownField() {
        return parseAppleAppClip({ headerImage: 'clip.png', localizations: {} });
      },
      // Matches the unknown field error that names the field.
      /ios\.appClip has unknown fields: headerImage/,
    );
    assert.throws(
      function parseEmptyLocales() {
        return parseAppleAppClip({ localizations: {} });
      },
      // Matches the empty locale list error.
      /ios\.appClip\.localizations must have at least one locale/,
    );
  });
});
