import assert from 'node:assert/strict';
import test from 'node:test';

import type { AppleDocument } from '#src/apple/documents';
import type { AppleReleaseClient } from '#src/apple/client';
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
): AppleReleaseClient {
  return {
    async findApp() {
      return { id: 'app-1', attributes: {} };
    },
    async request(method: string, path: string): Promise<AppleDocument> {
      appleRequests.push(`${method} ${path}`);

      return { data: { id: 'release-request-1', type: 'appStoreVersionReleaseRequests' } };
    },
    async findBuild() {
      return null;
    },
    async getPhasedRelease() {
      return null;
    },
    async createPhasedRelease() {
      return { id: 'phased-1', state: 'INACTIVE' };
    },
    async updatePhasedRelease() {
      return { id: 'phased-1', state: 'ACTIVE' };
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
      return 'version-1';
    },
    async submitForReview() {
      return 'submission-1';
    },
    async findOrCreateBundleId() {
      return 'bundle-1';
    },
    async createCertificate() {
      return { id: 'cert-1', content: '' };
    },
    async createProfile() {
      return { id: 'profile-1', content: '' };
    },
    async findEditableVersion() {
      const hasNoVersion = appStoreState == null;

      if (hasNoVersion) {
        return null;
      }

      return { id: 'version-1', attributes: { versionString: '1.0.0', appStoreState } };
    },
  };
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
