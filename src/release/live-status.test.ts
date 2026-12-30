import assert from 'node:assert/strict';
import test from 'node:test';

import { createAppleReply, createTestAppleCredentials } from '#src/apple/connection/apple-api.fake';
import { DEMO_ANDROID_APP, DEMO_IOS_APP, DEMO_PROJECT } from '#src/settings/demo-app.fake';
import type { LaunchSettings } from '#src/settings/launch-settings';
import { getLiveStatus } from '#src/release/live-status';
import { createFakePlayClient } from '#src/google-play/play-edit.fake';

const settings: LaunchSettings = {
  ...DEMO_PROJECT,
  ios: { ...DEMO_IOS_APP, version: '1.0.0' },
  android: { ...DEMO_ANDROID_APP, track: 'production' },
};

test('the live status reads both stores and publishes nothing', async function live(): Promise<void> {
  const play = createFakePlayClient([]);

  play.client.edits.tracks.list = async function listInternalTrack() {
    play.calls.push('list tracks');

    const releases = [{ versionCodes: ['12'], status: 'completed' }];

    return { data: { tracks: [{ track: 'internal', releases }] } };
  };

  const status = await getLiveStatus(settings, {
    appleCredentials: createTestAppleCredentials(),
    appleFetch: async function appleFetch(requestTarget): Promise<Response> {
      const url = String(requestTarget);

      const isAppLookup = url.includes('/apps?');

      if (isAppLookup) {
        return createAppleReply({ data: [{ id: 'app-1', attributes: { name: 'Demo' } }] });
      }

      const isVersionList = url.includes('/appStoreVersions?');

      if (isVersionList) {
        return createAppleReply({
          data: [{ id: 'version-1', attributes: { versionString: '1.0.0' } }],
        });
      }

      const isBuildLookup = url.includes('/build?');

      if (isBuildLookup) {
        return createAppleReply({
          data: { id: 'build-2', attributes: { version: '2', processingState: 'VALID' } },
        });
      }

      const isReviewSubmissionList = url.includes('/reviewSubmissions?');

      if (isReviewSubmissionList) {
        return createAppleReply({ data: [] });
      }

      return createAppleReply({ data: [] }, 404);
    },
    async loadServiceAccountKey() {
      return '{}';
    },
    createPlayEditClient() {
      return play.client;
    },
  });

  assert.equal(status.ios?.buildNumber, '2');
  assert.equal(status.ios?.version, '1.0.0');
  assert.deepEqual(status.android, { track: 'production', releases: [] });
  assert.deepEqual(status.androidTracks, [
    { track: 'internal', releases: [{ versionCodes: ['12'], status: 'completed' }] },
  ]);
  assert.deepEqual(play.calls, ['insert', 'list tracks']);
});
