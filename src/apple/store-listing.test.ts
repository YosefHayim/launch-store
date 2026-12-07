import assert from 'node:assert/strict';
import test from 'node:test';

import type { AppleDocument, AppleReleaseClient, AppleResource } from '#src/apple/client';
import { appleStoreListingSurface, parseAppleStoreListing } from '#src/apple/store-listing';
import type { LaunchSettings } from '#src/settings/launch-settings';
import type { StoreAccess } from '#src/store-sync/store-surface';

interface SentRequest {
  method: string;
  path: string;
  document: unknown;
}

interface FakeAppleStore {
  client: AppleReleaseClient;
  sentRequests: SentRequest[];
}

const iosApp = {
  name: 'Demo',
  bundleId: 'com.demo.app',
  version: '1.0.0',
  buildNumber: 1,
  scheme: 'Demo',
  projectPath: '.',
};

const listingSettings: LaunchSettings = {
  name: 'Demo',
  projectPath: '.',
  ios: {
    ...iosApp,
    listing: {
      'en-US': {
        appInfo: { name: 'Demo Puzzle', subtitle: 'Calm puzzles' },
        appStoreVersion: { description: 'A calm puzzle game.', whatsNew: 'Bug fixes.' },
      },
      he: { appInfo: { name: 'דמו' } },
    },
  },
};

const appInfosDocument: AppleDocument = {
  data: [{ type: 'appInfos', id: 'info-1', attributes: { state: 'PREPARE_FOR_SUBMISSION' } }],
};

const appInfoLocalizationsDocument: AppleDocument = {
  data: [
    {
      type: 'appInfoLocalizations',
      id: 'info-en',
      attributes: { locale: 'en-US', name: 'Demo', subtitle: 'Calm puzzles' },
    },
  ],
};

const versionLocalizationsDocument: AppleDocument = {
  data: [
    {
      type: 'appStoreVersionLocalizations',
      id: 'version-en',
      attributes: { locale: 'en-US', description: 'Old text.', whatsNew: 'Bug fixes.' },
    },
  ],
};

const preparingVersion: AppleResource = {
  id: 'version-1',
  attributes: { versionString: '1.0.0', appStoreState: 'PREPARE_FOR_SUBMISSION' },
};

function createFakeAppleStore(): FakeAppleStore {
  const sentRequests: SentRequest[] = [];
  const client: AppleReleaseClient = {
    async findApp() {
      return { id: 'app-1', attributes: {} };
    },
    async request(method: string, path: string, document?: unknown): Promise<AppleDocument> {
      const isRead = method == 'GET';

      if (!isRead) {
        sentRequests.push({ method, path, document });

        return { data: { type: 'stored', id: 'stored-1', attributes: {} } };
      }

      const isAppInfoList = path.startsWith('/apps/app-1/appInfos');

      if (isAppInfoList) {
        return appInfosDocument;
      }

      const isAppInfoLocalizationList = path.startsWith('/appInfos/info-1/appInfoLocalizations');

      if (isAppInfoLocalizationList) {
        return appInfoLocalizationsDocument;
      }

      const isVersionLocalizationList = path.startsWith(
        '/appStoreVersions/version-1/appStoreVersionLocalizations',
      );

      if (isVersionLocalizationList) {
        return versionLocalizationsDocument;
      }

      throw new Error(`App Store Connect GET ${path} failed (404).`);
    },
    async findBuild() {
      return null;
    },
    async getPhasedRelease() {
      return null;
    },
    async createPhasedRelease() {
      throw new Error('store listing must not create a phased release.');
    },
    async updatePhasedRelease() {
      throw new Error('store listing must not change a phased release.');
    },
    async getStoreStatus(appId, version) {
      return {
        appId,
        version,
        appStoreState: null,
        releaseType: null,
        buildNumber: null,
        buildProcessingState: null,
        reviewState: null,
        phasedReleaseState: null,
      };
    },
    async ensureVersion() {
      throw new Error('store listing must edit the version that already exists.');
    },
    async submitForReview() {
      throw new Error('store listing must not submit for review.');
    },
    async findOrCreateBundleId() {
      throw new Error('store listing must not touch bundle ids.');
    },
    async createCertificate() {
      throw new Error('store listing must not create certificates.');
    },
    async createProfile() {
      throw new Error('store listing must not create profiles.');
    },
    async findEditableVersion() {
      return preparingVersion;
    },
  };

  return { client, sentRequests };
}

function createFakeStoreAccess(client: AppleReleaseClient): StoreAccess {
  return {
    async getAppleClient() {
      return client;
    },
    async loadDemoAccountPassword() {
      return null;
    },
    async getPlayStoreListingClient() {
      throw new Error('Play is not used in this test.');
    },
  };
}

test('apple store listing plan lists the locale fields that differ', async function planAppleListingChanges(): Promise<void> {
  const appleStore = createFakeAppleStore();
  const surfacePlan = await appleStoreListingSurface.planChanges(
    listingSettings,
    createFakeStoreAccess(appleStore.client),
  );

  assert.ok(surfacePlan != null);
  assert.deepEqual(surfacePlan.manualBlockers, []);
  assert.deepEqual(surfacePlan.changes, [
    { field: 'en-US.name', live: 'Demo', planned: 'Demo Puzzle' },
    { field: 'he.name', live: null, planned: 'דמו' },
    { field: 'en-US.description', live: 'Old text.', planned: 'A calm puzzle game.' },
  ]);
  assert.deepEqual(appleStore.sentRequests, []);
});

test('apple store listing apply patches live localizations and creates new ones', async function applyAppleListingChanges(): Promise<void> {
  const appleStore = createFakeAppleStore();
  const surfacePlan = await appleStoreListingSurface.planChanges(
    listingSettings,
    createFakeStoreAccess(appleStore.client),
  );

  assert.ok(surfacePlan != null);
  await surfacePlan.applyChanges();

  assert.deepEqual(appleStore.sentRequests, [
    {
      method: 'PATCH',
      path: '/appInfoLocalizations/info-en',
      document: {
        data: { type: 'appInfoLocalizations', id: 'info-en', attributes: { name: 'Demo Puzzle' } },
      },
    },
    {
      method: 'POST',
      path: '/appInfoLocalizations',
      document: {
        data: {
          type: 'appInfoLocalizations',
          attributes: { name: 'דמו', locale: 'he' },
          relationships: { appInfo: { data: { type: 'appInfos', id: 'info-1' } } },
        },
      },
    },
    {
      method: 'PATCH',
      path: '/appStoreVersionLocalizations/version-en',
      document: {
        data: {
          type: 'appStoreVersionLocalizations',
          id: 'version-en',
          attributes: { description: 'A calm puzzle game.' },
        },
      },
    },
  ]);
});

test('apple store listing needs a name to add an app info locale', async function rejectNewLocaleWithoutName(): Promise<void> {
  const appleStore = createFakeAppleStore();
  const settingsWithoutName: LaunchSettings = {
    name: 'Demo',
    projectPath: '.',
    ios: { ...iosApp, listing: { fr: { appInfo: { subtitle: 'Puzzles calmes' } } } },
  };

  await assert.rejects(
    appleStoreListingSurface.planChanges(
      settingsWithoutName,
      createFakeStoreAccess(appleStore.client),
    ),
    { message: 'ios.listing.fr.appInfo.name is required to add the fr localization.' },
  );
});

test('apple store listing settings reject unknown and empty fields', function parseAppleListingSettings(): void {
  assert.equal(parseAppleStoreListing(undefined), null);
  assert.deepEqual(parseAppleStoreListing({ 'en-US': { appInfo: { name: 'Demo' } } }), {
    'en-US': { appInfo: { name: 'Demo' } },
  });
  assert.throws(
    function parseUnknownField() {
      parseAppleStoreListing({ 'en-US': { appInfo: { title: 'Demo' } } });
    },
    {
      message:
        'ios.listing.en-US.appInfo has unknown fields: title. Use name, subtitle, privacyPolicyUrl, privacyChoicesUrl.',
    },
  );
  assert.throws(
    function parseEmptyField() {
      parseAppleStoreListing({ 'en-US': { appStoreVersion: { keywords: '' } } });
    },
    { message: 'ios.listing.en-US.appStoreVersion.keywords is required.' },
  );
});
