import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { createAppleReply, createTestAppleCredentials } from '#src/apple/connection/apple-api.fake';
import { appleAppEventsSurface } from '#src/apple/app-events/surface';
import {
  parseAppleAppEvents,
  type AppleAppEvent,
  type AppleAppEvents,
} from '#src/apple/app-events/settings';
import { AppleClient } from '#src/apple/connection/client';
import type { IosAppSettings } from '#src/settings/ios-app';
import type { LaunchSettings } from '#src/settings/launch-settings';
import type { StoreAccess } from '#src/store-sync/store-surface';
import { createFakeStoreAccess } from '#src/store-sync/store-access.fake';
import { parseDocument } from '#src/unknown-fields';

interface SentAppleChange {
  route: string;
  sentDocument: unknown;
}

const SUMMER_SCHEDULE = {
  territories: ['USA', 'GBR'],
  publishStart: '2027-06-01T09:00:00Z',
  eventStart: '2027-06-02T09:00:00+02:00',
  eventEnd: '2027-06-09T09:00:00Z',
};

const SUMMER_SCHEDULE_LABEL =
  'GBR,USA: publish 2027-06-01T09:00:00.000Z, start 2027-06-02T07:00:00.000Z, end 2027-06-09T09:00:00.000Z';

const ENGLISH_CARD = {
  name: 'Summer Cup',
  shortDescription: 'Play the summer cup',
  longDescription: 'Win prizes in a week of summer games.',
};

function createSummerCup(): AppleAppEvent {
  return {
    badge: 'COMPETITION',
    purpose: 'KEEP_ACTIVE_USERS_INFORMED',
    territorySchedules: [SUMMER_SCHEDULE],
    localizations: { 'en-US': ENGLISH_CARD },
  };
}

function createAppEventSettings(appEvents: AppleAppEvents | null): LaunchSettings {
  const iosApp: IosAppSettings = {
    name: 'Demo',
    bundleId: 'com.demo.app',
    version: '1.0.0',
    buildNumber: 1,
    scheme: 'Demo',
    projectPath: '.',
  };
  const hasAppEvents = appEvents != null;

  if (hasAppEvents) {
    iosApp.appEvents = appEvents;
  }

  return { name: 'Demo', projectPath: '.', ios: iosApp };
}

function createLiveSummerCup(eventStatus: string): unknown {
  return {
    type: 'appEvents',
    id: 'event-live',
    attributes: {
      referenceName: 'summer-cup',
      badge: 'COMPETITION',
      purpose: 'KEEP_ACTIVE_USERS_INFORMED',
      eventState: eventStatus,
      priority: 'NORMAL',
      deepLink: 'demo://cup',
      territorySchedules: [
        {
          territories: ['GBR', 'USA'],
          publishStart: '2027-06-01T09:00:00Z',
          eventStart: '2027-06-02T07:00:00Z',
          eventEnd: '2027-06-09T09:00:00Z',
        },
      ],
    },
  };
}

describe('Apple in-app events', function describeAppleAppEvents() {
  let liveEvents: unknown[];
  let liveLocalizationsByEvent: Record<string, unknown[]>;
  let appleFetch: ReturnType<typeof mock.fn<typeof fetch>>;
  let storeAccess: StoreAccess;

  beforeEach(function createAppleStoreAccess() {
    liveEvents = [];
    liveLocalizationsByEvent = {};
    appleFetch = mock.fn<typeof fetch>(
      async function replyLikeAppStoreConnect(requestTarget, init) {
        const url = new URL(String(requestTarget));
        const route = `${init?.method ?? 'GET'} ${url.pathname}`;

        switch (route) {
          case 'GET /v1/apps':
            return createAppleReply({
              data: [{ type: 'apps', id: 'app-1', attributes: { bundleId: 'com.demo.app' } }],
            });
          case 'GET /v1/apps/app-1/appEvents':
            return createAppleReply({ data: liveEvents, links: {} });
          case 'GET /v1/appEvents/event-live/localizations':
            return createAppleReply({ data: liveLocalizationsByEvent['event-live'] ?? [] });
          case 'GET /v1/appEvents/event-new/localizations':
            return createAppleReply({ data: liveLocalizationsByEvent['event-new'] ?? [] });
          case 'POST /v1/appEvents':
            return createAppleReply(
              { data: { type: 'appEvents', id: 'event-new', attributes: {} } },
              201,
            );
          case 'PATCH /v1/appEvents/event-live':
            return createAppleReply({
              data: { type: 'appEvents', id: 'event-live', attributes: {} },
            });
          case 'POST /v1/appEventLocalizations':
            return createAppleReply(
              { data: { type: 'appEventLocalizations', id: 'localization-new', attributes: {} } },
              201,
            );
          case 'PATCH /v1/appEventLocalizations/localization-english':
            return createAppleReply({
              data: { type: 'appEventLocalizations', id: 'localization-english', attributes: {} },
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

  it('skips the surface when launch.config.ts has no in-app events', async function skipUndeclaredAppEvents() {
    const surfacePlan = await appleAppEventsSurface.planChanges(
      createAppEventSettings(null),
      storeAccess,
    );

    assert.equal(surfacePlan, null);
    assert.equal(appleFetch.mock.callCount(), 0);
  });

  it('creates a missing event as a draft and fills the localization Apple adds', async function createAppEvent() {
    liveLocalizationsByEvent['event-new'] = [
      {
        type: 'appEventLocalizations',
        id: 'localization-english',
        attributes: { locale: 'en-US' },
      },
    ];
    const summerCup = createSummerCup();
    summerCup.localizations['fr-FR'] = {
      name: 'Coupe d’été',
      shortDescription: 'Jouez la coupe',
      longDescription: 'Gagnez des prix pendant une semaine.',
    };

    const surfacePlan = await appleAppEventsSurface.planChanges(
      createAppEventSettings({ 'summer-cup': summerCup }),
      storeAccess,
    );

    assert.ok(surfacePlan != null);
    assert.deepEqual(surfacePlan.manualBlockers, []);
    assert.deepEqual(
      surfacePlan.changes.map(function pickChangedField(change) {
        return change.field;
      }),
      [
        'summer-cup.badge',
        'summer-cup.purpose',
        'summer-cup.territorySchedules',
        'summer-cup.localizations.en-US.name',
        'summer-cup.localizations.en-US.shortDescription',
        'summer-cup.localizations.en-US.longDescription',
        'summer-cup.localizations.fr-FR.name',
        'summer-cup.localizations.fr-FR.shortDescription',
        'summer-cup.localizations.fr-FR.longDescription',
      ],
    );
    assert.deepEqual(surfacePlan.changes[2], {
      field: 'summer-cup.territorySchedules',
      live: null,
      planned: SUMMER_SCHEDULE_LABEL,
    });

    await surfacePlan.applyChanges();

    assert.deepEqual(listSentChanges(), [
      {
        route: 'POST /v1/appEvents',
        sentDocument: {
          data: {
            type: 'appEvents',
            attributes: {
              referenceName: 'summer-cup',
              badge: 'COMPETITION',
              purpose: 'KEEP_ACTIVE_USERS_INFORMED',
              territorySchedules: [SUMMER_SCHEDULE],
            },
            relationships: { app: { data: { type: 'apps', id: 'app-1' } } },
          },
        },
      },
      {
        route: 'PATCH /v1/appEventLocalizations/localization-english',
        sentDocument: {
          data: {
            type: 'appEventLocalizations',
            id: 'localization-english',
            attributes: ENGLISH_CARD,
          },
        },
      },
      {
        route: 'POST /v1/appEventLocalizations',
        sentDocument: {
          data: {
            type: 'appEventLocalizations',
            attributes: {
              locale: 'fr-FR',
              name: 'Coupe d’été',
              shortDescription: 'Jouez la coupe',
              longDescription: 'Gagnez des prix pendant une semaine.',
            },
            relationships: { appEvent: { data: { type: 'appEvents', id: 'event-new' } } },
          },
        },
      },
    ]);
  });

  it('updates a changed draft event and its changed text only', async function updateDraftAppEvent() {
    liveEvents = [createLiveSummerCup('DRAFT')];
    liveLocalizationsByEvent['event-live'] = [
      {
        type: 'appEventLocalizations',
        id: 'localization-english',
        attributes: { locale: 'en-US', ...ENGLISH_CARD, name: 'Spring Cup' },
      },
    ];
    const summerCup = createSummerCup();
    summerCup.deepLink = 'demo://summer-cup';

    const surfacePlan = await appleAppEventsSurface.planChanges(
      createAppEventSettings({ 'summer-cup': summerCup }),
      storeAccess,
    );

    assert.ok(surfacePlan != null);
    assert.deepEqual(surfacePlan.changes, [
      { field: 'summer-cup.deepLink', live: 'demo://cup', planned: 'demo://summer-cup' },
      { field: 'summer-cup.localizations.en-US.name', live: 'Spring Cup', planned: 'Summer Cup' },
    ]);

    await surfacePlan.applyChanges();

    assert.deepEqual(listSentChanges(), [
      {
        route: 'PATCH /v1/appEvents/event-live',
        sentDocument: {
          data: {
            type: 'appEvents',
            id: 'event-live',
            attributes: {
              badge: 'COMPETITION',
              purpose: 'KEEP_ACTIVE_USERS_INFORMED',
              territorySchedules: [SUMMER_SCHEDULE],
              deepLink: 'demo://summer-cup',
            },
          },
        },
      },
      {
        route: 'PATCH /v1/appEventLocalizations/localization-english',
        sentDocument: {
          data: {
            type: 'appEventLocalizations',
            id: 'localization-english',
            attributes: ENGLISH_CARD,
          },
        },
      },
    ]);
  });

  it('does not send a text that did not change', async function keepUnchangedText() {
    liveEvents = [createLiveSummerCup('DRAFT')];
    liveLocalizationsByEvent['event-live'] = [
      {
        type: 'appEventLocalizations',
        id: 'localization-english',
        attributes: { locale: 'en-US', ...ENGLISH_CARD },
      },
    ];
    const summerCup = createSummerCup();
    summerCup.deepLink = 'demo://summer-cup';

    const surfacePlan = await appleAppEventsSurface.planChanges(
      createAppEventSettings({ 'summer-cup': summerCup }),
      storeAccess,
    );

    assert.ok(surfacePlan != null);

    await surfacePlan.applyChanges();

    const sentRoutes = listSentChanges().map(function pickRoute(sentChange) {
      return sentChange.route;
    });

    assert.deepEqual(sentRoutes, ['PATCH /v1/appEvents/event-live']);
  });

  it('leaves out an approved event that would change, and still sends the other events', async function leaveOutLockedAppEvent() {
    liveEvents = [createLiveSummerCup('APPROVED')];
    liveLocalizationsByEvent['event-live'] = [
      {
        type: 'appEventLocalizations',
        id: 'localization-english',
        attributes: { locale: 'en-US', ...ENGLISH_CARD },
      },
    ];
    const unchangedPlan = await appleAppEventsSurface.planChanges(
      createAppEventSettings({ 'summer-cup': createSummerCup() }),
      storeAccess,
    );

    assert.ok(unchangedPlan != null);
    assert.deepEqual(unchangedPlan.changes, []);

    const renamedCup = createSummerCup();
    renamedCup.badge = 'SPECIAL_EVENT';

    const surfacePlan = await appleAppEventsSurface.planChanges(
      createAppEventSettings({ 'summer-cup': renamedCup, 'winter-cup': createSummerCup() }),
      storeAccess,
    );

    assert.ok(surfacePlan != null);

    const [blocker] = surfacePlan.manualBlockers;
    const changedFields = surfacePlan.changes.map(function pickField(change) {
      return change.field;
    });

    assert.equal(blocker?.code, 'APPLE_EVENT_LOCKED');
    assert.equal(blocker?.leavesOut, 'item');
    assert.equal(
      blocker?.detail,
      'It is APPROVED, and Apple limits what can change once an event is in review or approved. Change it in App Store Connect. Not sent: summer-cup.badge.',
    );
    assert.ok(changedFields.includes('winter-cup.badge'));
    assert.equal(changedFields.includes('summer-cup.badge'), false);

    await surfacePlan.applyChanges();

    const sentChanges = JSON.stringify(listSentChanges());

    assert.ok(sentChanges.includes('winter-cup'));
    assert.equal(sentChanges.includes('event-live'), false);
  });

  it('takes schedule dates in time zones ahead of and behind UTC', function acceptTimeZones() {
    const travelSchedule = {
      ...SUMMER_SCHEDULE,
      eventStart: '2027-06-02T09:00:00+02:00',
      eventEnd: '2027-06-09T09:00:00-07:00',
    };
    const appEvents = parseAppleAppEvents({
      'summer-cup': { ...createSummerCup(), territorySchedules: [travelSchedule] },
    });

    assert.deepEqual(appEvents?.['summer-cup']?.territorySchedules, [travelSchedule]);
  });

  it('rejects unknown fields, unknown badges, and dates with no time zone', function rejectInvalidAppEvents() {
    assert.equal(parseAppleAppEvents(undefined), null);
    assert.throws(
      function parseUnknownField() {
        return parseAppleAppEvents({ 'summer-cup': { ...createSummerCup(), media: 'card.png' } });
      },
      // The error names the unknown field.
      /ios\.appEvents\.summer-cup has unknown fields: media/,
    );
    assert.throws(
      function parseUnknownBadge() {
        return parseAppleAppEvents({ 'summer-cup': { ...createSummerCup(), badge: 'SALE' } });
      },
      // The error names the badge field.
      /ios\.appEvents\.summer-cup\.badge must be one of/,
    );
    assert.throws(
      function parseDateWithNoTimeZone() {
        return parseAppleAppEvents({
          'summer-cup': {
            ...createSummerCup(),
            territorySchedules: [{ ...SUMMER_SCHEDULE, eventEnd: '2027-06-09T09:00:00' }],
          },
        });
      },
      // The error names the schedule date.
      /territorySchedules\[0\]\.eventEnd must be a date and time/,
    );
  });
});
