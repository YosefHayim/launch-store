import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { createAppleReply, createTestAppleCredentials } from '#src/apple/connection/apple-api.fake';
import { AppleClient } from '#src/apple/connection/client';
import type { LaunchSettings } from '#src/settings/launch-settings';
import { createFakeStoreAccess } from '#src/store-sync/store-access.fake';
import { parseDocument, requireFields } from '#src/unknown-fields';
import { runTestFlightCommand } from '#src/cli/testflight';
import { createQuietUi } from '#src/cli/ui.fake';

const settings: LaunchSettings = {
  name: 'Demo',
  projectPath: '/unused',
  ios: {
    name: 'Demo',
    bundleId: 'com.demo.app',
    version: '1.2.0',
    buildNumber: 7,
    scheme: 'Demo',
    projectPath: 'ios/Demo.xcodeproj',
    testflight: { whatToTest: { 'en-US': 'Try paying with a card.' } },
  },
};

describe('runTestFlightCommand', function describeTestFlightCommand() {
  let liveBuilds: unknown[];
  let appleFetch: ReturnType<typeof mock.fn<typeof fetch>>;
  let client: AppleClient;
  let agentMessages: string[];
  let liveReviewSubmissions: unknown[];

  beforeEach(function createAppleClient() {
    liveReviewSubmissions = [
      {
        type: 'betaAppReviewSubmissions',
        id: 'review-1',
        attributes: { betaReviewState: 'IN_REVIEW', submittedDate: '2026-12-06T09:00:00Z' },
      },
    ];
    liveBuilds = [
      { type: 'builds', id: 'build-7', attributes: { version: '7', processingState: 'VALID' } },
    ];
    agentMessages = [];
    appleFetch = mock.fn<typeof fetch>(
      async function replyLikeAppStoreConnect(requestTarget, init) {
        const url = new URL(String(requestTarget));
        const route = `${init?.method ?? 'GET'} ${url.pathname}`;

        switch (route) {
          case 'GET /v1/apps':
            return createAppleReply({
              data: [
                {
                  type: 'apps',
                  id: 'app-1',
                  attributes: { name: 'Demo', bundleId: 'com.demo.app' },
                },
              ],
            });
          case 'GET /v1/builds':
            return createAppleReply({ data: liveBuilds });
          case 'GET /v1/betaAppReviewSubmissions':
            return createAppleReply({ data: liveReviewSubmissions });
          case 'GET /v1/apps/app-1/betaGroups':
            return createAppleReply({
              data: [{ type: 'betaGroups', id: 'group-1', attributes: { name: 'Friends' } }],
            });
          case 'PATCH /v1/betaBuildLocalizations/localization-en':
          case 'POST /v1/betaGroups/group-1/relationships/builds':
            return createAppleReply({ data: [] });
          case 'POST /v1/betaAppReviewSubmissions':
            return createAppleReply({
              data: {
                type: 'betaAppReviewSubmissions',
                id: 'review-2',
                attributes: { betaReviewState: 'WAITING_FOR_REVIEW' },
              },
            });
          case 'GET /v1/builds/build-7/betaBuildLocalizations':
            return createAppleReply({
              data: [
                {
                  type: 'betaBuildLocalizations',
                  id: 'localization-en',
                  attributes: { locale: 'en-US', whatsNew: 'Try paying with a card.' },
                },
              ],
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

  function collectAgentMessage(message: string): void {
    agentMessages.push(message);
  }

  function pickAgentReport(): Record<string, unknown> {
    return requireFields(
      parseDocument(agentMessages[0] ?? '', 'testflight json'),
      'testflight json',
    );
  }

  function listSentMethods(): string[] {
    return appleFetch.mock.calls.map(function pickMethod(call) {
      return call.arguments[1]?.method ?? 'GET';
    });
  }

  function listSentChanges(): unknown[] {
    const changeCalls = appleFetch.mock.calls.filter(function hasSentBody(call) {
      return call.arguments[1]?.body != null;
    });

    return changeCalls.map(function parseSentBody(call) {
      return parseDocument(String(call.arguments[1]?.body), 'App Store Connect change');
    });
  }

  it('status reports beta review and what to test for agents', async function reportStatus() {
    await runTestFlightCommand({
      ui: createQuietUi(false),
      out: collectAgentMessage,
      testflightTask: { action: 'status' },
      yes: false,
      isAgentReportRequested: true,
      settings,
      storeAccess: createFakeStoreAccess({ appleClient: client }),
    });

    assert.deepEqual(pickAgentReport(), {
      schemaVersion: 1,
      command: 'testflight',
      testflightStatus: {
        buildId: 'build-7',
        betaReviewState: 'IN_REVIEW',
        submittedAt: '2026-12-06T09:00:00Z',
        whatToTest: { 'en-US': 'Try paying with a card.' },
      },
    });
  });

  it("submit sends the processed build to beta review with the app's notes and groups", async function submitProcessedBuild() {
    liveReviewSubmissions = [];

    await runTestFlightCommand({
      ui: createQuietUi(true),
      out: collectAgentMessage,
      testflightTask: { action: 'submit' },
      yes: true,
      isAgentReportRequested: true,
      settings: {
        name: 'Demo',
        projectPath: '/unused',
        ios: {
          name: 'Demo',
          bundleId: 'com.demo.app',
          version: '1.2.0',
          buildNumber: 7,
          scheme: 'Demo',
          projectPath: 'ios/Demo.xcodeproj',
          testflight: { whatToTest: { 'en-US': 'Try the new cart.' }, groups: ['Friends'] },
        },
      },
      storeAccess: createFakeStoreAccess({ appleClient: client }),
    });

    assert.deepEqual(pickAgentReport(), {
      schemaVersion: 1,
      command: 'testflight',
      testflightSubmission: {
        buildId: 'build-7',
        updatedWhatToTestLocales: ['en-US'],
        addedGroupNames: ['Friends'],
        betaReviewState: 'WAITING_FOR_REVIEW',
        isAlreadySubmitted: false,
      },
    });
    assert.deepEqual(listSentChanges(), [
      {
        data: {
          type: 'betaBuildLocalizations',
          id: 'localization-en',
          attributes: { whatsNew: 'Try the new cart.' },
        },
      },
      { data: [{ type: 'builds', id: 'build-7' }] },
      {
        data: {
          type: 'betaAppReviewSubmissions',
          relationships: { build: { data: { type: 'builds', id: 'build-7' } } },
        },
      },
    ]);
  });

  it('submit changes nothing when the user declines', async function declineSubmit() {
    await assert.rejects(
      function submitDeclined() {
        return runTestFlightCommand({
          ui: createQuietUi(false),
          out: collectAgentMessage,
          testflightTask: { action: 'submit' },
          yes: false,
          settings,
          storeAccess: createFakeStoreAccess({ appleClient: client }),
        });
      },
      { message: 'Cancelled.' },
    );
    assert.deepEqual(listSentMethods(), ['GET', 'GET']);
  });

  it('submit asks for a processed build first', async function rejectMissingBuild() {
    liveBuilds = [];

    await assert.rejects(
      function submitWithoutBuild() {
        return runTestFlightCommand({
          ui: createQuietUi(true),
          out: collectAgentMessage,
          testflightTask: { action: 'submit' },
          yes: true,
          settings,
          storeAccess: createFakeStoreAccess({ appleClient: client }),
        });
      },
      {
        message:
          'No processed build for version 1.2.0 in App Store Connect. Run launch upload --platform ios first.',
      },
    );
    assert.deepEqual(listSentMethods(), ['GET', 'GET']);
  });
});
