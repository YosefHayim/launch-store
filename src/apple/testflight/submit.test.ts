import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { createAppleReply, createTestAppleCredentials } from '#src/apple/connection/apple-api.fake';
import { AppleClient } from '#src/apple/connection/client';
import { getBetaCrashLog, listBetaFeedback } from '#src/apple/testflight/feedback';
import {
  getTestFlightStatus,
  parseTestFlightSettings,
  submitToTestFlight,
} from '#src/apple/testflight/submit';
import { parseDocument } from '#src/unknown-fields';

interface SentAppleChange {
  route: string;
  sentDocument: unknown;
}

describe('TestFlight', function describeTestFlight() {
  let liveReviewSubmissions: unknown[];
  let appleFetch: ReturnType<typeof mock.fn<typeof fetch>>;
  let client: AppleClient;

  beforeEach(function createAppleClient() {
    liveReviewSubmissions = [];
    appleFetch = mock.fn<typeof fetch>(
      async function replyLikeAppStoreConnect(requestTarget, init) {
        const url = new URL(String(requestTarget));
        const route = `${init?.method ?? 'GET'} ${url.pathname}`;

        switch (route) {
          case 'GET /v1/apps/app-1/betaGroups':
            return createAppleReply({
              data: [{ type: 'betaGroups', id: 'group-1', attributes: { name: 'Friends' } }],
            });
          case 'GET /v1/builds/build-7/betaBuildLocalizations':
            return createAppleReply({
              data: [
                {
                  type: 'betaBuildLocalizations',
                  id: 'localization-en',
                  attributes: { locale: 'en-US', whatsNew: 'Try sign in.' },
                },
                {
                  type: 'betaBuildLocalizations',
                  id: 'localization-de',
                  attributes: { locale: 'de-DE', whatsNew: 'Anmeldung testen.' },
                },
              ],
            });
          case 'POST /v1/betaBuildLocalizations':
            return createAppleReply(
              { data: { type: 'betaBuildLocalizations', id: 'localization-fr', attributes: {} } },
              201,
            );
          case 'PATCH /v1/betaBuildLocalizations/localization-en':
            return createAppleReply({
              data: { type: 'betaBuildLocalizations', id: 'localization-en', attributes: {} },
            });
          case 'POST /v1/betaGroups/group-1/relationships/builds':
            return new Response(null, { status: 204 });
          case 'GET /v1/betaAppReviewSubmissions':
            return createAppleReply({ data: liveReviewSubmissions });
          case 'POST /v1/betaAppReviewSubmissions':
            return createAppleReply(
              {
                data: {
                  type: 'betaAppReviewSubmissions',
                  id: 'review-1',
                  attributes: { betaReviewState: 'WAITING_FOR_REVIEW' },
                },
              },
              201,
            );
          case 'GET /v1/apps/app-1/betaFeedbackScreenshotSubmissions':
            return createAppleReply({
              data: [
                {
                  type: 'betaFeedbackScreenshotSubmissions',
                  id: 'screenshot-1',
                  attributes: {
                    createdDate: '2026-12-05T09:00:00Z',
                    comment: 'The button is cut off.',
                    email: 'tester@example.com',
                    deviceModel: 'iPhone16,1',
                    osVersion: '19.1',
                    screenshots: [
                      {
                        url: 'https://example.com/screenshot-1.png',
                        width: 1179,
                        height: 2556,
                        expirationDate: '2026-12-06T09:00:00Z',
                      },
                    ],
                  },
                },
              ],
            });
          case 'GET /v1/apps/app-1/betaFeedbackCrashSubmissions':
            return createAppleReply({
              data: [
                {
                  type: 'betaFeedbackCrashSubmissions',
                  id: 'crash-1',
                  attributes: {
                    createdDate: '2026-12-06T09:00:00Z',
                    comment: 'It closed when I paid.',
                    email: 'tester@example.com',
                    deviceModel: 'iPhone16,1',
                    osVersion: '19.1',
                  },
                },
              ],
            });
          case 'GET /v1/betaFeedbackCrashSubmissions/crash-1/crashLog':
            return createAppleReply({
              data: {
                type: 'betaCrashLogs',
                id: 'log-1',
                attributes: { logText: 'Thread 0 crashed' },
              },
            });
          case 'GET /v1/betaFeedbackCrashSubmissions/crash-2/crashLog':
            return createAppleReply({
              data: { type: 'betaCrashLogs', id: 'log-2', attributes: {} },
            });
          default:
            return createAppleReply({ errors: [{ detail: `Unexpected ${route}` }] }, 404);
        }
      },
    );
    client = new AppleClient(createTestAppleCredentials(), {
      fetchImpl: appleFetch,
      maxRetries: 0,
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
      const serializedDocument = init?.body;
      const hasSerializedDocument = serializedDocument != null;

      if (hasSerializedDocument) {
        sentDocument = parseDocument(String(serializedDocument), 'sent document');
      }

      sentChanges.push({ route: `${method} ${url.pathname}`, sentDocument });
    }

    return sentChanges;
  }

  it('submit sets what to test, adds the build to groups, and sends it to beta review', async function submitBuild() {
    const testflightSubmission = await submitToTestFlight({
      client,
      appId: 'app-1',
      buildId: 'build-7',
      testflightSettings: {
        whatToTest: {
          'en-US': 'Try paying with a card.',
          'de-DE': 'Anmeldung testen.',
          'fr-FR': 'Essayez de payer.',
        },
        groups: ['Friends'],
      },
    });

    assert.deepEqual(testflightSubmission, {
      buildId: 'build-7',
      updatedWhatToTestLocales: ['en-US', 'fr-FR'],
      addedGroupNames: ['Friends'],
      betaReviewState: 'WAITING_FOR_REVIEW',
      isAlreadySubmitted: false,
    });
    assert.deepEqual(listSentChanges(), [
      {
        route: 'PATCH /v1/betaBuildLocalizations/localization-en',
        sentDocument: {
          data: {
            type: 'betaBuildLocalizations',
            id: 'localization-en',
            attributes: { whatsNew: 'Try paying with a card.' },
          },
        },
      },
      {
        route: 'POST /v1/betaBuildLocalizations',
        sentDocument: {
          data: {
            type: 'betaBuildLocalizations',
            attributes: { locale: 'fr-FR', whatsNew: 'Essayez de payer.' },
            relationships: { build: { data: { type: 'builds', id: 'build-7' } } },
          },
        },
      },
      {
        route: 'POST /v1/betaGroups/group-1/relationships/builds',
        sentDocument: { data: [{ type: 'builds', id: 'build-7' }] },
      },
      {
        route: 'POST /v1/betaAppReviewSubmissions',
        sentDocument: {
          data: {
            type: 'betaAppReviewSubmissions',
            relationships: { build: { data: { type: 'builds', id: 'build-7' } } },
          },
        },
      },
    ]);
  });

  it('submit keeps a build that is already in beta review', async function keepSubmittedBuild() {
    liveReviewSubmissions = [
      {
        type: 'betaAppReviewSubmissions',
        id: 'review-0',
        attributes: { betaReviewState: 'IN_REVIEW' },
      },
    ];

    const testflightSubmission = await submitToTestFlight({
      client,
      appId: 'app-1',
      buildId: 'build-7',
      testflightSettings: undefined,
    });

    assert.deepEqual(testflightSubmission, {
      buildId: 'build-7',
      updatedWhatToTestLocales: [],
      addedGroupNames: [],
      betaReviewState: 'IN_REVIEW',
      isAlreadySubmitted: true,
    });
    assert.deepEqual(listSentChanges(), []);
  });

  it('submit stops before any write when a group does not exist', async function rejectMissingGroup() {
    await assert.rejects(
      function submitToMissingGroup() {
        return submitToTestFlight({
          client,
          appId: 'app-1',
          buildId: 'build-7',
          testflightSettings: {
            whatToTest: { 'en-US': 'Try paying with a card.' },
            groups: ['Strangers'],
          },
        });
      },
      {
        message:
          'TestFlight group Strangers does not exist. Add it to ios.testers and run launch sync, or create it in App Store Connect.',
      },
    );
    assert.deepEqual(listSentChanges(), []);
  });

  it('status shows beta review and what to test', async function showStatus() {
    liveReviewSubmissions = [
      {
        type: 'betaAppReviewSubmissions',
        id: 'review-0',
        attributes: { betaReviewState: 'APPROVED', submittedDate: '2026-12-04T09:00:00Z' },
      },
    ];

    const testflightStatus = await getTestFlightStatus(client, 'build-7');

    assert.deepEqual(testflightStatus, {
      buildId: 'build-7',
      betaReviewState: 'APPROVED',
      submittedAt: '2026-12-04T09:00:00Z',
      whatToTest: { 'en-US': 'Try sign in.', 'de-DE': 'Anmeldung testen.' },
    });
  });

  it('feedback lists screenshots and crashes newest first', async function listFeedback() {
    const betaFeedback = await listBetaFeedback(client, 'app-1');
    const tester = { email: 'tester@example.com', deviceModel: 'iPhone16,1', osVersion: '19.1' };

    assert.deepEqual(betaFeedback, [
      {
        id: 'crash-1',
        kind: 'crash',
        createdAt: '2026-12-06T09:00:00Z',
        comment: 'It closed when I paid.',
        tester,
        screenshotUrls: [],
      },
      {
        id: 'screenshot-1',
        kind: 'screenshot',
        createdAt: '2026-12-05T09:00:00Z',
        comment: 'The button is cut off.',
        tester,
        screenshotUrls: ['https://example.com/screenshot-1.png'],
      },
    ]);
  });

  it('crash-log returns the log of one crash', async function showCrashLog() {
    assert.equal(await getBetaCrashLog(client, 'crash-1'), 'Thread 0 crashed');
  });

  it('crash-log fails when Apple has no log for the crash', async function rejectMissingCrashLog() {
    await assert.rejects(
      function getMissingCrashLog() {
        return getBetaCrashLog(client, 'crash-2');
      },
      { message: 'TestFlight feedback crash-2 has no crash log.' },
    );
  });
});

describe('parseTestFlightSettings', function describeTestFlightSettings() {
  it('reads what to test and groups', function readSettings() {
    assert.deepEqual(
      parseTestFlightSettings({ whatToTest: { 'en-US': 'Try sign in.' }, groups: ['Friends'] }),
      { whatToTest: { 'en-US': 'Try sign in.' }, groups: ['Friends'] },
    );
  });

  it('rejects an unknown field', function rejectUnknownField() {
    assert.throws(
      function parseUnknownField() {
        return parseTestFlightSettings({ notes: 'Try sign in.' });
      },
      { message: 'ios.testflight has unknown fields: notes. Use whatToTest, groups.' },
    );
  });
});
