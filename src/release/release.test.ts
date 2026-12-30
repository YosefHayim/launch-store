import assert from 'node:assert/strict';
import test from 'node:test';

import { createDemoAppStore } from '#src/apple/connection/apple-api.fake';
import type { AppleDocument, AppleResource } from '#src/apple/connection/documents';
import type { AppleRequestClient } from '#src/apple/connection/client';
import { releaseApp } from '#src/release/release';
import type { LaunchSettings } from '#src/settings/launch-settings';

const iosSettings: LaunchSettings = {
  name: 'Demo',
  projectPath: '.',
  ios: {
    name: 'Demo',
    bundleId: 'com.demo.app',
    version: '1.0.0',
    buildNumber: 4,
    scheme: 'Demo',
    projectPath: '.',
  },
};

function createAppleClientFake(
  appStoreState: string | null,
  appleRequests: string[],
): AppleRequestClient {
  const versions: AppleResource[] = [];

  if (appStoreState != null) {
    versions.push({ id: 'version-1', attributes: { versionString: '1.0.0', appStoreState } });
  }

  return createDemoAppStore({
    versions,
    async request(method: string, path: string): Promise<AppleDocument> {
      appleRequests.push(`${method} ${path}`);

      return { data: { id: 'release-request-1', type: 'appStoreVersionReleaseRequests' } };
    },
  });
}

test('release ios releases a version that waits for the developer after approval', async function releaseApproved(): Promise<void> {
  const appleRequests: string[] = [];
  const appleClient = createAppleClientFake('PENDING_DEVELOPER_RELEASE', appleRequests);
  const appRelease = await releaseApp({
    settings: iosSettings,
    platform: 'ios',
    approval: { yes: true },
    dependencies: { appleClient },
  });

  assert.deepEqual(appleRequests, ['POST /appStoreVersionReleaseRequests']);
  assert.deepEqual(appRelease, {
    platform: 'ios',
    released: true,
    details: ['Version 1.0.0', 'Released to the App Store after approval'],
  });
});

test('release ios refuses a version that is still in review', async function stillInReview(): Promise<void> {
  const appleRequests: string[] = [];
  const appleClient = createAppleClientFake('WAITING_FOR_REVIEW', appleRequests);

  await assert.rejects(
    function releaseInReview() {
      return releaseApp({
        settings: iosSettings,
        platform: 'ios',
        approval: { yes: true },
        dependencies: { appleClient },
      });
    },
    {
      message:
        'Version 1.0.0 is WAITING_FOR_REVIEW, not waiting for release. launch release only publishes a version that App Review approved with releaseType manual.',
    },
  );
  assert.deepEqual(appleRequests, []);
});

test('release ios points to launch submit when no version exists', async function noVersion(): Promise<void> {
  const appleClient = createAppleClientFake(null, []);

  await assert.rejects(
    function releaseMissingVersion() {
      return releaseApp({
        settings: iosSettings,
        platform: 'ios',
        approval: { yes: true },
        dependencies: { appleClient },
      });
    },
    {
      message:
        'App Store Connect has no version 1.0.0 waiting for release. Run launch submit first.',
    },
  );
});

test('release ios names the open version when it is not the configured one', async function otherVersionOpen(): Promise<void> {
  const appleRequests: string[] = [];
  const appleClient = createDemoAppStore({
    versions: [
      {
        id: 'version-2',
        attributes: { versionString: '1.1.0', appStoreState: 'PREPARE_FOR_SUBMISSION' },
      },
    ],
    async request(method: string, path: string): Promise<AppleDocument> {
      appleRequests.push(`${method} ${path}`);

      return { data: [] };
    },
  });

  await assert.rejects(
    function releaseOtherVersion() {
      return releaseApp({
        settings: iosSettings,
        platform: 'ios',
        approval: { yes: true },
        dependencies: { appleClient },
      });
    },
    {
      message:
        'App Store Connect has version 1.1.0 open (PREPARE_FOR_SUBMISSION), but launch.config.ts declares 1.0.0. launch release only publishes the declared version.',
    },
  );
  assert.deepEqual(appleRequests, []);
});

test('release android explains that Play Console publishes held changes', async function androidRelease(): Promise<void> {
  const appRelease = await releaseApp({
    settings: { name: 'Demo', projectPath: '.' },
    platform: 'android',
    approval: { yes: true },
  });

  assert.equal(appRelease.released, false);
  // Matches the Play Console page that publishes held changes.
  assert.match(appRelease.details[0] ?? '', /Play Console > Publishing overview/);
});
