import assert from 'node:assert/strict';
import test from 'node:test';

import { runRolloutCommand } from '#src/cli/rollout';
import { createQuietUi } from '#src/cli/ui.fake';
import type { PlayEditClient, PlayRelease } from '#src/google-play/client';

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
      name: 'Demo',
      projectPath: '.',
      android: {
        name: 'Demo',
        packageName: 'com.demo.app',
        version: '1.2.0',
        versionCode: 12,
        track: 'production',
        projectPath: '.',
      },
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
