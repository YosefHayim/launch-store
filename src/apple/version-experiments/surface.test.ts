import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { createAppleReply, createTestAppleCredentials } from '#src/apple/connection/apple-api.fake';
import { AppleClient } from '#src/apple/connection/client';
import { appleExperimentsSurface } from '#src/apple/version-experiments/surface';
import {
  parseAppleExperiments,
  type AppleExperiments,
} from '#src/apple/version-experiments/settings';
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

function createExperimentSettings(experiments: AppleExperiments | null): LaunchSettings {
  const iosApp: IosAppSettings = {
    name: 'Demo',
    bundleId: 'com.demo.app',
    version: '1.0.0',
    buildNumber: 1,
    scheme: 'Demo',
    projectPath: '.',
  };
  const hasExperiments = experiments != null;

  if (hasExperiments) {
    iosApp.experiments = experiments;
  }

  return { name: 'Demo', projectPath: '.', ios: iosApp };
}

function createIconTest(): AppleExperiments {
  return {
    'icon-test': {
      trafficProportion: 30,
      treatments: { 'Blue icon': { appIconName: 'AppIconBlue' } },
    },
  };
}

function createLiveExperiment(experimentStatus: string, startDate: string | null): unknown {
  return {
    type: 'appStoreVersionExperiments',
    id: 'experiment-live',
    attributes: {
      name: 'icon-test',
      platform: 'IOS',
      trafficProportion: 20,
      state: experimentStatus,
      startDate,
    },
  };
}

describe('Apple product page tests', function describeAppleExperiments() {
  let liveExperiments: unknown[];
  let liveTreatments: unknown[];
  let appleFetch: ReturnType<typeof mock.fn<typeof fetch>>;
  let storeAccess: StoreAccess;

  beforeEach(function createAppleStoreAccess() {
    liveExperiments = [];
    liveTreatments = [];
    appleFetch = mock.fn<typeof fetch>(
      async function replyLikeAppStoreConnect(requestTarget, init) {
        const url = new URL(String(requestTarget));
        const route = `${init?.method ?? 'GET'} ${url.pathname}`;

        switch (route) {
          case 'GET /v1/apps':
            return createAppleReply({
              data: [{ type: 'apps', id: 'app-1', attributes: { bundleId: 'com.demo.app' } }],
            });
          case 'GET /v1/apps/app-1/appStoreVersionExperimentsV2':
            return createAppleReply({ data: liveExperiments, links: {} });
          case 'GET /v2/appStoreVersionExperiments/experiment-live/appStoreVersionExperimentTreatments':
            return createAppleReply({ data: liveTreatments });
          case 'POST /v2/appStoreVersionExperiments':
            return createAppleReply(
              {
                data: { type: 'appStoreVersionExperiments', id: 'experiment-new', attributes: {} },
              },
              201,
            );
          case 'PATCH /v2/appStoreVersionExperiments/experiment-live':
            return createAppleReply({
              data: { type: 'appStoreVersionExperiments', id: 'experiment-live', attributes: {} },
            });
          case 'POST /v1/appStoreVersionExperimentTreatments':
            return createAppleReply(
              {
                data: {
                  type: 'appStoreVersionExperimentTreatments',
                  id: 'treatment-new',
                  attributes: {},
                },
              },
              201,
            );
          case 'PATCH /v1/appStoreVersionExperimentTreatments/treatment-blue':
            return createAppleReply({
              data: {
                type: 'appStoreVersionExperimentTreatments',
                id: 'treatment-blue',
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

  it('skips the surface when launch.config.ts has no product page tests', async function skipUndeclaredExperiments() {
    const surfacePlan = await appleExperimentsSurface.planChanges(
      createExperimentSettings(null),
      storeAccess,
    );

    assert.equal(surfacePlan, null);
    assert.equal(appleFetch.mock.callCount(), 0);
  });

  it('creates a missing test with its treatments and asks for review before it starts', async function createMissingExperiment() {
    const iconTest: AppleExperiments = {
      'icon-test': {
        trafficProportion: 30,
        started: true,
        treatments: { 'Blue icon': { appIconName: 'AppIconBlue' }, 'Green icon': {} },
      },
    };

    const surfacePlan = await appleExperimentsSurface.planChanges(
      createExperimentSettings(iconTest),
      storeAccess,
    );

    assert.ok(surfacePlan != null);
    assert.deepEqual(
      surfacePlan.manualBlockers.map(function pickBlockerCode(blocker) {
        return blocker.code;
      }),
      ['APPLE_EXPERIMENT_REVIEW'],
    );
    assert.deepEqual(surfacePlan.changes, [
      { field: 'icon-test.trafficProportion', live: null, planned: '30' },
      { field: 'icon-test.treatments.Blue icon', live: null, planned: 'Blue icon' },
      { field: 'icon-test.treatments.Blue icon.appIconName', live: null, planned: 'AppIconBlue' },
      { field: 'icon-test.treatments.Green icon', live: null, planned: 'Green icon' },
    ]);

    // A test that still has to be reviewed can already be created.
    const approvedPlans = await approveLaunchPlan([surfacePlan], { yes: true });

    assert.deepEqual(approvedPlans, [surfacePlan]);

    await surfacePlan.applyChanges();

    const experimentLink = { data: { type: 'appStoreVersionExperiments', id: 'experiment-new' } };

    assert.deepEqual(listSentChanges(), [
      {
        route: 'POST /v2/appStoreVersionExperiments',
        sentDocument: {
          data: {
            type: 'appStoreVersionExperiments',
            attributes: { name: 'icon-test', platform: 'IOS', trafficProportion: 30 },
            relationships: { app: { data: { type: 'apps', id: 'app-1' } } },
          },
        },
      },
      {
        route: 'POST /v1/appStoreVersionExperimentTreatments',
        sentDocument: {
          data: {
            type: 'appStoreVersionExperimentTreatments',
            attributes: { name: 'Blue icon', appIconName: 'AppIconBlue' },
            relationships: { appStoreVersionExperimentV2: experimentLink },
          },
        },
      },
      {
        route: 'POST /v1/appStoreVersionExperimentTreatments',
        sentDocument: {
          data: {
            type: 'appStoreVersionExperimentTreatments',
            attributes: { name: 'Green icon' },
            relationships: { appStoreVersionExperimentV2: experimentLink },
          },
        },
      },
    ]);
  });

  it('updates the traffic share and app icon of a test being prepared', async function updatePreparedExperiment() {
    liveExperiments = [createLiveExperiment('PREPARE_FOR_SUBMISSION', null)];
    liveTreatments = [
      {
        type: 'appStoreVersionExperimentTreatments',
        id: 'treatment-blue',
        attributes: { name: 'Blue icon', appIconName: 'AppIconNavy' },
      },
    ];

    const surfacePlan = await appleExperimentsSurface.planChanges(
      createExperimentSettings(createIconTest()),
      storeAccess,
    );

    assert.ok(surfacePlan != null);
    assert.deepEqual(surfacePlan.manualBlockers, []);
    assert.deepEqual(surfacePlan.changes, [
      { field: 'icon-test.trafficProportion', live: '20', planned: '30' },
      {
        field: 'icon-test.treatments.Blue icon.appIconName',
        live: 'AppIconNavy',
        planned: 'AppIconBlue',
      },
    ]);

    await surfacePlan.applyChanges();

    assert.deepEqual(listSentChanges(), [
      {
        route: 'PATCH /v2/appStoreVersionExperiments/experiment-live',
        sentDocument: {
          data: {
            type: 'appStoreVersionExperiments',
            id: 'experiment-live',
            attributes: { trafficProportion: 30 },
          },
        },
      },
      {
        route: 'PATCH /v1/appStoreVersionExperimentTreatments/treatment-blue',
        sentDocument: {
          data: {
            type: 'appStoreVersionExperimentTreatments',
            id: 'treatment-blue',
            attributes: { appIconName: 'AppIconBlue' },
          },
        },
      },
    ]);
  });

  it('starts a test App Review accepted', async function startAcceptedExperiment() {
    liveExperiments = [createLiveExperiment('ACCEPTED', null)];
    liveTreatments = [
      {
        type: 'appStoreVersionExperimentTreatments',
        id: 'treatment-blue',
        attributes: { name: 'Blue icon', appIconName: 'AppIconBlue' },
      },
    ];
    const acceptedTest: AppleExperiments = {
      'icon-test': {
        trafficProportion: 20,
        started: true,
        treatments: { 'Blue icon': { appIconName: 'AppIconBlue' } },
      },
    };

    const surfacePlan = await appleExperimentsSurface.planChanges(
      createExperimentSettings(acceptedTest),
      storeAccess,
    );

    assert.ok(surfacePlan != null);
    assert.deepEqual(surfacePlan.changes, [
      { field: 'icon-test.started', live: 'false', planned: 'true' },
    ]);

    await surfacePlan.applyChanges();

    assert.deepEqual(listSentChanges(), [
      {
        route: 'PATCH /v2/appStoreVersionExperiments/experiment-live',
        sentDocument: {
          data: {
            type: 'appStoreVersionExperiments',
            id: 'experiment-live',
            attributes: { started: true },
          },
        },
      },
    ]);
  });

  it('leaves out a test in review that would change, and sends nothing for it', async function leaveOutLockedExperiment() {
    liveExperiments = [createLiveExperiment('IN_REVIEW', null)];

    const surfacePlan = await appleExperimentsSurface.planChanges(
      createExperimentSettings(createIconTest()),
      storeAccess,
    );

    assert.ok(surfacePlan != null);

    const [blocker] = surfacePlan.manualBlockers;

    assert.equal(blocker?.code, 'APPLE_EXPERIMENT_LOCKED');
    assert.equal(blocker?.leavesOut, 'item');
    assert.deepEqual(surfacePlan.changes, []);

    await surfacePlan.applyChanges();

    assert.deepEqual(listSentChanges(), []);
  });

  it('saves every iOS test with its treatments for a snapshot', async function captureExperiments() {
    liveExperiments = [
      createLiveExperiment('ACCEPTED', '2026-12-01T00:00:00Z'),
      {
        type: 'appStoreVersionExperiments',
        id: 'experiment-mac',
        attributes: { name: 'mac-test', platform: 'MAC_OS', trafficProportion: 50 },
      },
    ];
    liveTreatments = [
      {
        type: 'appStoreVersionExperimentTreatments',
        id: 'treatment-blue',
        attributes: { name: 'Blue icon', appIconName: 'AppIconBlue' },
      },
      {
        type: 'appStoreVersionExperimentTreatments',
        id: 'treatment-green',
        attributes: { name: 'Green icon', appIconName: null },
      },
    ];

    const capturedSettings = await appleExperimentsSurface.captureLiveSettings?.(
      createExperimentSettings(null),
      storeAccess,
    );

    assert.deepEqual(capturedSettings, {
      ios: {
        experiments: {
          'icon-test': {
            trafficProportion: 20,
            started: true,
            treatments: { 'Blue icon': { appIconName: 'AppIconBlue' }, 'Green icon': {} },
          },
        },
      },
    });
  });

  it('rejects unknown fields, a traffic share outside 1 to 100, and a test with no treatment', function rejectInvalidExperiments() {
    assert.equal(parseAppleExperiments(undefined), null);
    assert.throws(
      function parseUnknownField() {
        return parseAppleExperiments({
          'icon-test': { ...createIconTest()['icon-test'], screenshots: ['blue.png'] },
        });
      },
      // The error names the unknown field.
      /ios\.experiments\.icon-test has unknown fields: screenshots/,
    );
    assert.throws(
      function parseLargeTrafficShare() {
        return parseAppleExperiments({
          'icon-test': { ...createIconTest()['icon-test'], trafficProportion: 150 },
        });
      },
      // The error names the traffic share field.
      /ios\.experiments\.icon-test\.trafficProportion must be a whole number from 1 to 100/,
    );
    assert.throws(
      function parseTestWithNoTreatment() {
        return parseAppleExperiments({ 'icon-test': { trafficProportion: 30, treatments: {} } });
      },
      // The error names the empty treatments.
      /ios\.experiments\.icon-test\.treatments must have at least one treatment/,
    );
  });
});
