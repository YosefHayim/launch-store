import assert from 'node:assert/strict';
import test from 'node:test';

import { createAppleReply, createTestAppleCredentials } from '#src/apple/connection/apple-api.fake';
import type { LaunchSettings } from '#src/settings/launch-settings';
import { getLiveStatus } from '#src/release/live-status';
import type { PlayEditClient } from '#src/google-play/client';

const settings: LaunchSettings = {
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
  android: {
    name: 'Demo',
    packageName: 'com.demo.app',
    version: '1.0.0',
    versionCode: 1,
    track: 'production',
    projectPath: '.',
  },
};

test('getLiveStatus reads both stores without publishing', async function live(): Promise<void> {
  const playCalls: string[] = [];
  const playClient: PlayEditClient = {
    edits: {
      async insert() {
        playCalls.push('insert');

        return { data: { id: 'read-edit' } };
      },
      async validate() {
        playCalls.push('validate');
      },
      bundles: {
        async list() {
          return { data: {} };
        },
        async upload() {
          playCalls.push('upload');

          return { data: { versionCode: 1 } };
        },
      },
      deobfuscationfiles: {
        async upload() {
          return { data: {} };
        },
      },
      tracks: {
        async list() {
          playCalls.push('list');

          return {
            data: {
              tracks: [
                { track: 'internal', releases: [{ versionCodes: ['12'], status: 'completed' }] },
              ],
            },
          };
        },
        async get() {
          playCalls.push('get');

          return { data: { track: 'production', releases: [] } };
        },
        async update() {
          playCalls.push('update');
        },
      },
      async commit() {
        playCalls.push('commit');
      },
    },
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
      return playClient;
    },
  });

  assert.equal(status.ios?.buildNumber, '2');
  assert.equal(status.ios?.version, '1.0.0');
  assert.deepEqual(status.android, { track: 'production', releases: [] });
  assert.deepEqual(status.androidTracks, [
    { track: 'internal', releases: [{ versionCodes: ['12'], status: 'completed' }] },
  ]);
  assert.deepEqual(playCalls, ['insert', 'list']);
});
