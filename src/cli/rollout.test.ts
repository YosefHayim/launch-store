import assert from 'node:assert/strict';
import test from 'node:test';

import { runRolloutCommand } from '#src/cli/rollout';
import { createQuietUi } from '#src/cli/ui.fake';
import type { PlayEditClient, PlayRelease } from '#src/google-play/client';
import { DEMO_ANDROID_APP, DEMO_PROJECT } from '#src/settings/demo-app.fake';

test('--version-code picks the Play release that is changed', async function holdChosenRelease() {
  const sentReleases: PlayRelease[] = [];
  const playClient: PlayEditClient = {
    edits: {
      async insert() {
        return { data: { id: 'edit-1' } };
      },
      async validate() {},
      bundles: {
        async list() {
          return { data: {} };
        },
        async upload() {
          return { data: {} };
        },
      },
      deobfuscationfiles: {
        async upload() {
          return { data: {} };
        },
      },
      tracks: {
        async list() {
          return { data: { tracks: [] } };
        },
        async get() {
          return {
            data: {
              track: 'production',
              releases: [
                { versionCodes: ['11'], status: 'inProgress', userFraction: 0.5 },
                { versionCodes: ['12'], status: 'inProgress', userFraction: 0.05 },
              ],
            },
          };
        },
        async update(trackUpdate) {
          sentReleases.push(...trackUpdate.requestBody.releases);
        },
      },
      async commit() {},
    },
  };

  await runRolloutCommand({
    ui: createQuietUi(true),
    action: 'hold',
    platform: 'android',
    versionCode: '12',
    yes: true,
    settings: {
      ...DEMO_PROJECT,
      android: { ...DEMO_ANDROID_APP, versionCode: 12 },
    },
    dependencies: {
      async loadServiceAccountKey() {
        return '{}';
      },
      createPlayEditClient() {
        return playClient;
      },
    },
  });

  assert.deepEqual(sentReleases, [
    { versionCodes: ['11'], status: 'inProgress', userFraction: 0.5 },
    { versionCodes: ['12'], status: 'halted', userFraction: 0.05 },
  ]);
});
