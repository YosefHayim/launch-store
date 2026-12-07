import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import test from 'node:test';

import type { AppleCredentials } from '#src/apple/client';
import type { LaunchSettings } from '#src/settings/launch-settings';
import { getLiveStatus } from '#src/release/live-status';
import type { PlayEditClient } from '#src/google-play/play-releases';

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
    appleCredentials: createCredentials(),
    appleFetch: async function appleFetch(requestTarget): Promise<Response> {
      const url = String(requestTarget);

      const isAppLookup = url.includes('/apps?');

      if (isAppLookup) {
        return createDocumentReply({ data: [{ id: 'app-1', attributes: { name: 'Demo' } }] });
      }

      const isVersionList = url.includes('/appStoreVersions?');

      if (isVersionList) {
        return createDocumentReply({
          data: [{ id: 'version-1', attributes: { versionString: '1.0.0' } }],
        });
      }

      const isBuildLookup = url.includes('/build?');

      if (isBuildLookup) {
        return createDocumentReply({
          data: { id: 'build-2', attributes: { version: '2', processingState: 'VALID' } },
        });
      }

      const isReviewSubmissionList = url.includes('/reviewSubmissions?');

      if (isReviewSubmissionList) {
        return createDocumentReply({ data: [] });
      }

      return createDocumentReply({ data: [] }, 404);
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

function createCredentials(): AppleCredentials {
  const pair = generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });

  return { keyId: 'KEY', issuerId: 'ISSUER', privateKey: pair.privateKey };
}

function createDocumentReply(document: unknown, status = 200): Response {
  return new Response(JSON.stringify(document), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}
