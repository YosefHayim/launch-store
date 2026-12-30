import assert from 'node:assert/strict';
import test from 'node:test';

import { createDemoAppStore } from '#src/apple/connection/apple-api.fake';
import type { AppleDocument, AppleResource } from '#src/apple/connection/documents';
import { getStoreStatus } from '#src/apple/versions/store-status';

const newerVersion: AppleResource = {
  id: 'version-2',
  attributes: { versionString: '1.3.0', appStoreState: 'PREPARE_FOR_SUBMISSION' },
};

const liveVersion: AppleResource = {
  id: 'version-1',
  attributes: { versionString: '1.2.0', appStoreState: 'READY_FOR_SALE' },
};

function createStoreWithVersions(versions: AppleResource[]) {
  return createDemoAppStore({
    versions,
    async request(): Promise<AppleDocument> {
      return { data: null };
    },
  });
}

test('the store status shows the configured version, not the first one Apple lists', async function configuredVersion(): Promise<void> {
  const client = createStoreWithVersions([newerVersion, liveVersion]);
  const storeStatus = await getStoreStatus(client, 'app-1', '1.2.0');

  assert.equal(storeStatus.version, '1.2.0');
  assert.equal(storeStatus.appStoreState, 'READY_FOR_SALE');
});

test('the store status shows the first listed version when the configured one is not in the store', async function unknownVersion(): Promise<void> {
  const client = createStoreWithVersions([newerVersion, liveVersion]);
  const storeStatus = await getStoreStatus(client, 'app-1', '9.9.9');

  assert.equal(storeStatus.version, '1.3.0');
});

test('the store status of an app with no version yet is empty', async function noVersion(): Promise<void> {
  const client = createStoreWithVersions([]);
  const storeStatus = await getStoreStatus(client, 'app-1', '1.2.0');

  assert.deepEqual(storeStatus, {
    appId: 'app-1',
    version: null,
    appStoreState: null,
    releaseType: null,
    buildNumber: null,
    buildProcessingState: null,
    reviewState: null,
    phasedReleaseState: null,
  });
});
