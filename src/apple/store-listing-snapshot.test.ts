import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock, type Mock } from 'node:test';

import { createAppleReply, createTestAppleCredentials } from '#src/apple/connection/apple-api.fake';
import { AppleClient } from '#src/apple/connection/client';
import { appleStoreListingSurface } from '#src/apple/store-listing/surface';
import type { LaunchSettings } from '#src/settings/launch-settings';
import { createFakeStoreAccess } from '#src/store-sync/store-access.fake';
import type { StoreAccess } from '#src/store-sync/store-surface';

const APPLE_API = 'https://api.appstoreconnect.apple.com/v1';

const appleCredentials = createTestAppleCredentials();

const iosSettings: LaunchSettings = {
  name: 'Demo',
  projectPath: '.',
  ios: {
    name: 'Demo',
    bundleId: 'com.demo.app',
    version: '1.0.0',
    buildNumber: 1,
    scheme: 'Demo',
    projectPath: '.',
  },
};

const appDocument = {
  data: [{ type: 'apps', id: 'app-1', attributes: { bundleId: 'com.demo.app' } }],
};

const appInfosDocument = {
  data: [{ type: 'appInfos', id: 'info-1', attributes: { state: 'PREPARE_FOR_SUBMISSION' } }],
};

const appInfoLocalizationsDocument = {
  data: [
    {
      type: 'appInfoLocalizations',
      id: 'info-en',
      attributes: {
        locale: 'en-US',
        name: 'Demo',
        subtitle: 'Calm puzzles',
        privacyPolicyUrl: null,
      },
    },
    { type: 'appInfoLocalizations', id: 'info-he', attributes: { locale: 'he', name: 'דמו' } },
  ],
};

const versionsDocument = {
  data: [
    {
      type: 'appStoreVersions',
      id: 'version-1',
      attributes: { versionString: '1.0.0', appStoreState: 'PREPARE_FOR_SUBMISSION' },
    },
  ],
};

const versionLocalizationsDocument = {
  data: [
    {
      type: 'appStoreVersionLocalizations',
      id: 'version-en',
      attributes: {
        locale: 'en-US',
        description: 'A calm puzzle game.',
        keywords: 'puzzle,calm',
        whatsNew: null,
      },
    },
  ],
};

/** Answers like App Store Connect for an app with an English and a Hebrew listing. */
async function replyWithListing(requestTarget: Parameters<typeof fetch>[0]): Promise<Response> {
  const url = String(requestTarget);
  const isAppLookup = url.startsWith(`${APPLE_API}/apps?filter[bundleId]=com.demo.app`);

  if (isAppLookup) {
    return createAppleReply(appDocument);
  }

  const isAppInfoLookup = url.startsWith(`${APPLE_API}/apps/app-1/appInfos?`);

  if (isAppInfoLookup) {
    return createAppleReply(appInfosDocument);
  }

  const isVersionLookup = url.startsWith(`${APPLE_API}/apps/app-1/appStoreVersions?`);

  if (isVersionLookup) {
    return createAppleReply(versionsDocument);
  }

  const isAppInfoLocalizationList = url.startsWith(
    `${APPLE_API}/appInfos/info-1/appInfoLocalizations?`,
  );

  if (isAppInfoLocalizationList) {
    return createAppleReply(appInfoLocalizationsDocument);
  }

  const isVersionLocalizationList = url.startsWith(
    `${APPLE_API}/appStoreVersions/version-1/appStoreVersionLocalizations?`,
  );

  if (isVersionLocalizationList) {
    return createAppleReply(versionLocalizationsDocument);
  }

  return createAppleReply({ errors: [{ detail: `No canned reply for ${url}` }] }, 400);
}

/** Answers like App Store Connect for an app with no version being prepared. */
async function replyWithoutEditableVersion(
  requestTarget: Parameters<typeof fetch>[0],
): Promise<Response> {
  const isVersionLookup = String(requestTarget).startsWith(
    `${APPLE_API}/apps/app-1/appStoreVersions?`,
  );

  if (isVersionLookup) {
    return createAppleReply({ data: [] });
  }

  return replyWithListing(requestTarget);
}

describe('appleStoreListingSurface.captureLiveSettings', function describeListingCapture() {
  let appleFetch: Mock<typeof fetch>;
  let storeAccess: StoreAccess;

  beforeEach(function createAppleStore() {
    appleFetch = mock.fn<typeof fetch>(replyWithListing);
    storeAccess = createFakeStoreAccess({
      appleClient: new AppleClient(appleCredentials, { fetchImpl: appleFetch, maxRetries: 0 }),
    });
  });

  afterEach(function resetAppleStore() {
    mock.reset();
  });

  it('saves every live locale and leaves out empty fields', async function captureListing() {
    const capturedSettings = await appleStoreListingSurface.captureLiveSettings?.(
      iosSettings,
      storeAccess,
    );

    assert.deepEqual(capturedSettings, {
      ios: {
        listing: {
          'en-US': {
            appInfo: { name: 'Demo', subtitle: 'Calm puzzles' },
            appStoreVersion: { description: 'A calm puzzle game.', keywords: 'puzzle,calm' },
          },
          he: { appInfo: { name: 'דמו' } },
        },
      },
    });
  });

  it('saves only the app info when no version is being prepared', async function captureAppInfoOnly() {
    appleFetch.mock.mockImplementation(replyWithoutEditableVersion);

    const capturedSettings = await appleStoreListingSurface.captureLiveSettings?.(
      iosSettings,
      storeAccess,
    );

    assert.deepEqual(capturedSettings, {
      ios: {
        listing: {
          'en-US': { appInfo: { name: 'Demo', subtitle: 'Calm puzzles' } },
          he: { appInfo: { name: 'דמו' } },
        },
      },
    });
  });

  it('only reads the store', async function captureWithoutWrites() {
    await appleStoreListingSurface.captureLiveSettings?.(iosSettings, storeAccess);

    const filteringStoreWrites = appleFetch.mock.calls.filter(function isStoreWrite(call) {
      const method = call.arguments[1]?.method ?? 'GET';

      return method != 'GET';
    });

    assert.deepEqual(filteringStoreWrites, []);
  });

  it('fails when launch.config.ts has no ios app', async function captureWithoutIosApp() {
    await assert.rejects(
      async function captureMissingApp() {
        await appleStoreListingSurface.captureLiveSettings?.(
          { name: 'Demo', projectPath: '.' },
          storeAccess,
        );
      },
      { message: 'launch.config.ts has no ios app, so there is no App Store listing to save.' },
    );
  });
});
