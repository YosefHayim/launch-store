import assert from 'node:assert/strict';
import test from 'node:test';

import { appleTestersSurface, parseAppleBetaTesters } from '#src/apple/beta-testers';
import type { AppleDocument } from '#src/apple/documents';
import type { AppleReleaseClient } from '#src/apple/client';
import type { LaunchSettings } from '#src/settings/launch-settings';
import { createFakeStoreAccess } from '#src/store-sync/store-access.fake';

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

const testersSettings: LaunchSettings = {
  name: 'Demo',
  projectPath: '.',
  ios: {
    ...iosApp,
    testers: {
      Friends: ['A@demo.app', 'new@demo.app', 'new@demo.app'],
      Press: ['a@demo.app'],
    },
  },
};

const betaGroupsDocument: AppleDocument = {
  data: [{ type: 'betaGroups', id: 'group-friends', attributes: { name: 'Friends' } }],
};

const friendsTestersDocument: AppleDocument = {
  data: [{ type: 'betaTesters', id: 'tester-a', attributes: { email: 'a@demo.app' } }],
};

const knownTesterDocument: AppleDocument = {
  data: [{ type: 'betaTesters', id: 'tester-a', attributes: { email: 'a@demo.app' } }],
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

        return { data: { type: 'betaGroups', id: 'group-press', attributes: {} } };
      }

      const isGroupList = path.startsWith('/apps/app-1/betaGroups');

      if (isGroupList) {
        return betaGroupsDocument;
      }

      const isFriendsTesterList = path.startsWith('/betaGroups/group-friends/betaTesters');

      if (isFriendsTesterList) {
        return friendsTestersDocument;
      }

      const isKnownTesterLookup = path.startsWith('/betaTesters?filter[email]=a%40demo.app');

      if (isKnownTesterLookup) {
        return knownTesterDocument;
      }

      const isTesterLookup = path.startsWith('/betaTesters?');

      if (isTesterLookup) {
        return { data: [] };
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
      throw new Error('testers must not create a phased release.');
    },
    async updatePhasedRelease() {
      throw new Error('testers must not change a phased release.');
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
      throw new Error('testers must not create a version.');
    },
    async submitForReview() {
      throw new Error('testers must not submit for review.');
    },
    async findOrCreateBundleId() {
      throw new Error('testers must not touch bundle ids.');
    },
    async createCertificate() {
      throw new Error('testers must not create certificates.');
    },
    async createProfile() {
      throw new Error('testers must not create profiles.');
    },
    async findEditableVersion() {
      return null;
    },
  };

  return { client, sentRequests };
}

test('apple testers are skipped when the settings file has none', async function skipAppleTesters(): Promise<void> {
  const surfacePlan = await appleTestersSurface.planChanges(
    { name: 'Demo', projectPath: '.', ios: iosApp },
    createFakeStoreAccess(),
  );

  assert.equal(surfacePlan, null);
});

test('apple testers plan lists new groups and new emails only', async function planAppleTesters(): Promise<void> {
  const appleStore = createFakeAppleStore();
  const surfacePlan = await appleTestersSurface.planChanges(
    testersSettings,
    createFakeStoreAccess({ appleClient: appleStore.client }),
  );

  assert.ok(surfacePlan != null);
  assert.deepEqual(surfacePlan.changes, [
    { field: 'Friends.new@demo.app', live: null, planned: 'new@demo.app' },
    { field: 'group', live: null, planned: 'Press' },
    { field: 'Press.a@demo.app', live: null, planned: 'a@demo.app' },
  ]);
  assert.deepEqual(appleStore.sentRequests, []);
});

test('apple testers apply creates the missing group and adds known and new testers', async function applyAppleTesters(): Promise<void> {
  const appleStore = createFakeAppleStore();
  const surfacePlan = await appleTestersSurface.planChanges(
    testersSettings,
    createFakeStoreAccess({ appleClient: appleStore.client }),
  );

  assert.ok(surfacePlan != null);
  await surfacePlan.applyChanges();

  assert.deepEqual(appleStore.sentRequests, [
    {
      method: 'POST',
      path: '/betaTesters',
      document: {
        data: {
          type: 'betaTesters',
          attributes: { email: 'new@demo.app' },
          relationships: {
            betaGroups: { data: [{ type: 'betaGroups', id: 'group-friends' }] },
          },
        },
      },
    },
    {
      method: 'POST',
      path: '/betaGroups',
      document: {
        data: {
          type: 'betaGroups',
          attributes: { name: 'Press', isInternalGroup: false },
          relationships: { app: { data: { type: 'apps', id: 'app-1' } } },
        },
      },
    },
    {
      method: 'POST',
      path: '/betaGroups/group-press/relationships/betaTesters',
      document: { data: [{ type: 'betaTesters', id: 'tester-a' }] },
    },
  ]);
});

test('parseAppleBetaTesters rejects a group that is not a list of emails', function rejectAppleTesters(): void {
  assert.throws(
    function parseGroupWithoutList() {
      return parseAppleBetaTesters({ Friends: 'a@demo.app' });
    },
    { message: 'ios.testers.Friends must be a list of text.' },
  );
  assert.throws(
    function parseGroupWithEmptyEmail() {
      return parseAppleBetaTesters({ Friends: [''] });
    },
    { message: 'ios.testers.Friends[0] must be non-empty text.' },
  );
});
