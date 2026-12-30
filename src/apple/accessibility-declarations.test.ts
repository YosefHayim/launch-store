import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import {
  appleAccessibilitySurface,
  parseAppleAccessibility,
  type AppleAccessibility,
} from '#src/apple/accessibility-declarations';
import { createAppleReply, createTestAppleCredentials } from '#src/apple/connection/apple-api.fake';
import { AppleClient } from '#src/apple/connection/client';
import type { IosAppSettings } from '#src/settings/ios-app';
import type { LaunchSettings } from '#src/settings/launch-settings';
import type { StoreAccess } from '#src/store-sync/store-surface';
import { createFakeStoreAccess } from '#src/store-sync/store-access.fake';
import { parseDocument } from '#src/unknown-fields';

const NOT_SUPPORTED_ANSWERS = {
  supportsAudioDescriptions: false,
  supportsCaptions: false,
  supportsDarkInterface: false,
  supportsDifferentiateWithoutColorAlone: false,
  supportsLargerText: false,
  supportsReducedMotion: false,
  supportsSufficientContrast: false,
  supportsVoiceControl: false,
  supportsVoiceover: false,
};

interface SentAppleChange {
  route: string;
  sentDocument: unknown;
}

function createAccessibilitySettings(accessibility: AppleAccessibility | null): LaunchSettings {
  const iosApp: IosAppSettings = {
    name: 'Demo',
    bundleId: 'com.demo.app',
    version: '1.0.0',
    buildNumber: 1,
    scheme: 'Demo',
    projectPath: '.',
  };
  const hasAccessibility = accessibility != null;

  if (hasAccessibility) {
    iosApp.accessibility = accessibility;
  }

  return { name: 'Demo', projectPath: '.', ios: iosApp };
}

describe('Apple accessibility labels', function describeAppleAccessibility() {
  let liveDeclarations: unknown[];
  let appleFetch: ReturnType<typeof mock.fn<typeof fetch>>;
  let storeAccess: StoreAccess;

  beforeEach(function createAppleStoreAccess() {
    liveDeclarations = [];
    appleFetch = mock.fn<typeof fetch>(
      async function replyLikeAppStoreConnect(requestTarget, init) {
        const url = new URL(String(requestTarget));
        const route = `${init?.method ?? 'GET'} ${url.pathname}`;

        switch (route) {
          case 'GET /v1/apps':
            return createAppleReply({
              data: [{ type: 'apps', id: 'app-1', attributes: { bundleId: 'com.demo.app' } }],
            });
          case 'GET /v1/apps/app-1/accessibilityDeclarations':
            return createAppleReply({ data: liveDeclarations });
          case 'POST /v1/accessibilityDeclarations':
            return createAppleReply(
              {
                data: { type: 'accessibilityDeclarations', id: 'declaration-new', attributes: {} },
              },
              201,
            );
          case 'PATCH /v1/accessibilityDeclarations/declaration-new':
          case 'PATCH /v1/accessibilityDeclarations/declaration-draft':
            return createAppleReply({
              data: {
                type: 'accessibilityDeclarations',
                id: url.pathname.split('/').at(-1),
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
      const serializedDocument = init?.body;
      const hasSerializedDocument = serializedDocument != null;

      if (hasSerializedDocument) {
        sentDocument = parseDocument(String(serializedDocument), 'sent document');
      }

      sentChanges.push({ route: `${method} ${url.pathname}`, sentDocument });
    }

    return sentChanges;
  }

  it('skips the surface when launch.config.ts has no accessibility labels', async function skipUndeclaredAccessibility() {
    const surfacePlan = await appleAccessibilitySurface.planChanges(
      createAccessibilitySettings(null),
      storeAccess,
    );

    assert.equal(surfacePlan, null);
    assert.equal(appleFetch.mock.callCount(), 0);
  });

  it('plans every feature of a family with nothing published, then creates and publishes it', async function publishNewDeclaration() {
    const surfacePlan = await appleAccessibilitySurface.planChanges(
      createAccessibilitySettings({ IPHONE: ['supportsVoiceover'] }),
      storeAccess,
    );

    assert.ok(surfacePlan != null);
    assert.equal(surfacePlan.changes.length, 9);
    assert.deepEqual(surfacePlan.changes[0], {
      field: 'IPHONE.supportsAudioDescriptions',
      live: null,
      planned: 'not supported',
    });
    assert.deepEqual(surfacePlan.changes[8], {
      field: 'IPHONE.supportsVoiceover',
      live: null,
      planned: 'supported',
    });

    await surfacePlan.applyChanges();

    assert.deepEqual(listSentChanges(), [
      {
        route: 'POST /v1/accessibilityDeclarations',
        sentDocument: {
          data: {
            type: 'accessibilityDeclarations',
            attributes: {
              deviceFamily: 'IPHONE',
              ...NOT_SUPPORTED_ANSWERS,
              supportsVoiceover: true,
            },
            relationships: { app: { data: { type: 'apps', id: 'app-1' } } },
          },
        },
      },
      {
        route: 'PATCH /v1/accessibilityDeclarations/declaration-new',
        sentDocument: {
          data: {
            type: 'accessibilityDeclarations',
            id: 'declaration-new',
            attributes: { publish: true },
          },
        },
      },
    ]);
  });

  it('plans only the features that differ from the published labels, and publishes the draft', async function publishDraftDeclaration() {
    liveDeclarations = [
      {
        type: 'accessibilityDeclarations',
        id: 'declaration-published',
        attributes: {
          deviceFamily: 'IPHONE',
          state: 'PUBLISHED',
          ...NOT_SUPPORTED_ANSWERS,
          supportsVoiceover: true,
        },
      },
      {
        type: 'accessibilityDeclarations',
        id: 'declaration-draft',
        attributes: { deviceFamily: 'IPHONE', state: 'DRAFT', ...NOT_SUPPORTED_ANSWERS },
      },
      {
        type: 'accessibilityDeclarations',
        id: 'declaration-ipad',
        attributes: { deviceFamily: 'IPAD', state: 'PUBLISHED', ...NOT_SUPPORTED_ANSWERS },
      },
    ];

    const surfacePlan = await appleAccessibilitySurface.planChanges(
      createAccessibilitySettings({ IPHONE: ['supportsVoiceover', 'supportsDarkInterface'] }),
      storeAccess,
    );

    assert.ok(surfacePlan != null);
    assert.deepEqual(surfacePlan.changes, [
      { field: 'IPHONE.supportsDarkInterface', live: 'not supported', planned: 'supported' },
    ]);

    await surfacePlan.applyChanges();

    assert.deepEqual(listSentChanges(), [
      {
        route: 'PATCH /v1/accessibilityDeclarations/declaration-draft',
        sentDocument: {
          data: {
            type: 'accessibilityDeclarations',
            id: 'declaration-draft',
            attributes: {
              ...NOT_SUPPORTED_ANSWERS,
              supportsDarkInterface: true,
              supportsVoiceover: true,
              publish: true,
            },
          },
        },
      },
    ]);
  });

  it('plans no change when the published labels match', async function keepMatchingDeclaration() {
    liveDeclarations = [
      {
        type: 'accessibilityDeclarations',
        id: 'declaration-published',
        attributes: { deviceFamily: 'IPHONE', state: 'PUBLISHED', ...NOT_SUPPORTED_ANSWERS },
      },
    ];

    const surfacePlan = await appleAccessibilitySurface.planChanges(
      createAccessibilitySettings({ IPHONE: [] }),
      storeAccess,
    );

    assert.ok(surfacePlan != null);
    assert.deepEqual(surfacePlan.changes, []);
  });

  it('captures the supported features of each published family', async function captureDeclarations() {
    liveDeclarations = [
      {
        type: 'accessibilityDeclarations',
        id: 'declaration-published',
        attributes: {
          deviceFamily: 'IPHONE',
          state: 'PUBLISHED',
          ...NOT_SUPPORTED_ANSWERS,
          supportsCaptions: true,
          supportsLargerText: true,
        },
      },
      {
        type: 'accessibilityDeclarations',
        id: 'declaration-draft',
        attributes: {
          deviceFamily: 'IPAD',
          state: 'DRAFT',
          ...NOT_SUPPORTED_ANSWERS,
          supportsCaptions: true,
        },
      },
    ];

    const capturedSettings = await appleAccessibilitySurface.captureLiveSettings?.(
      createAccessibilitySettings(null),
      storeAccess,
    );

    assert.deepEqual(capturedSettings, {
      ios: { accessibility: { IPHONE: ['supportsCaptions', 'supportsLargerText'] } },
    });
  });

  it('parses accessibility labels and rejects unknown families and features', function parseAccessibility() {
    assert.equal(parseAppleAccessibility(undefined), null);
    assert.deepEqual(parseAppleAccessibility({ IPAD: ['supportsCaptions'] }), {
      IPAD: ['supportsCaptions'],
    });
    assert.throws(
      function parseUnknownFamily() {
        parseAppleAccessibility({ ANDROID: [] });
      },
      // Matches the error that rejects the ANDROID device family.
      /ios\.accessibility device family ANDROID must be one of: IPHONE/,
    );
    assert.throws(
      function parseUnknownFeature() {
        parseAppleAccessibility({ IPHONE: ['supportsTelepathy'] });
      },
      // Matches the error that rejects the unknown supportsTelepathy feature.
      /ios\.accessibility\.IPHONE feature supportsTelepathy must be one of/,
    );
  });
});
