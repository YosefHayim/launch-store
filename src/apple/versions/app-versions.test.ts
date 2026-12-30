import assert from 'node:assert/strict';
import test from 'node:test';

import { ensureVersion } from '#src/apple/versions/app-versions';
import type { AppleRequestClient } from '#src/apple/connection/client';

interface FakeVersionStore {
  client: AppleRequestClient;
  sentRequests: string[];
  readPaths: string[];
}

function createVersionStore(versionString: string, appStoreState: string): FakeVersionStore {
  const sentRequests: string[] = [];
  const readPaths: string[] = [];
  const client: AppleRequestClient = {
    async request(method, path) {
      if (method == 'GET') {
        readPaths.push(path);

        return { data: [{ id: 'version-1', attributes: { versionString, appStoreState } }] };
      }

      sentRequests.push(`${method} ${path}`);

      return { data: { id: 'version-new' } };
    },
  };

  return { client, sentRequests, readPaths };
}

for (const openState of [
  'PREPARE_FOR_SUBMISSION',
  'DEVELOPER_REJECTED',
  'REJECTED',
  'METADATA_REJECTED',
  'INVALID_BINARY',
]) {
  test(`submitting stops when another version is ${openState} and names both numbers`, async function stopOnOtherVersion(): Promise<void> {
    const versionStore = createVersionStore('1.1.0', openState);

    await assert.rejects(
      ensureVersion({
        client: versionStore.client,
        appId: 'app-1',
        versionString: '1.2.0',
        buildId: 'build-1',
      }),
      {
        message:
          'App Store Connect has version 1.1.0 open, but launch.config.ts declares 1.2.0. Rename or remove the open version, then try again.',
      },
    );
    assert.deepEqual(versionStore.sentRequests, []);
  });
}

test('a new version is created next to one that is already on sale', async function createNextVersion(): Promise<void> {
  const versionStore = createVersionStore('1.1.0', 'READY_FOR_SALE');
  const versionId = await ensureVersion({
    client: versionStore.client,
    appId: 'app-1',
    versionString: '1.2.0',
  });

  assert.equal(versionId, 'version-new');
});

test('versions of the Mac or TV app are left out', async function readOnlyIosVersions(): Promise<void> {
  const versionStore = createVersionStore('1.2.0', 'PREPARE_FOR_SUBMISSION');

  await ensureVersion({ client: versionStore.client, appId: 'app-1', versionString: '1.2.0' });

  assert.ok(versionStore.readPaths[0]?.includes('filter[platform]=IOS'));
});
