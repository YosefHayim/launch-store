import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  getPlayTrack,
  releaseToPlay,
  setPlayRollout,
  type PlayEditClient,
  type PlayRelease,
} from '#src/google-play/play-releases';

test('releaseToPlay validates, uploads, and commits a completed release', async function release(): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'launch-play-'));
  const aabPath = join(directory, 'app.aab');
  await writeFile(aabPath, 'aab');
  const calls: string[] = [];
  let capturedRelease: PlayRelease | null = null;
  let reviewBehavior = '';
  const client: PlayEditClient = {
    edits: {
      async insert() {
        calls.push('insert');

        return { data: { id: 'edit-1' } };
      },
      async validate() {
        calls.push('validate');
      },
      bundles: {
        async upload(bundleUpload) {
          calls.push('upload');
          assert.equal(bundleUpload.editId, 'edit-1');

          return { data: { versionCode: 12 } };
        },
      },
      tracks: {
        async get() {
          return { data: { track: 'production', releases: [] } };
        },
        async update(trackUpdate) {
          calls.push('update');
          // This flow sends exactly one release in the track update.
          capturedRelease = trackUpdate.requestBody.releases[0] ?? null;
        },
      },
      async commit(editCommit) {
        calls.push('commit');
        reviewBehavior = editCommit.changesInReviewBehavior;
      },
    },
  };
  const versionCode = await releaseToPlay(client, {
    app: {
      name: 'Demo',
      packageName: 'com.demo.app',
      version: '1.0.0',
      versionCode: 1,
      track: 'production',
      projectPath: '.',
    },
    aabPath,
  });

  assert.equal(versionCode, '12');
  assert.deepEqual(calls, ['insert', 'upload', 'update', 'validate', 'commit']);
  assert.deepEqual(capturedRelease, { versionCodes: ['12'], status: 'completed' });
  assert.equal(reviewBehavior, 'ERROR_IF_IN_REVIEW');
});

test('releaseToPlay sends release notes and a staged rollout fraction', async function staged(): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'launch-play-rollout-'));
  const aabPath = join(directory, 'app.aab');
  await writeFile(aabPath, 'aab');
  let capturedRelease: PlayRelease | null = null;
  const client: PlayEditClient = {
    edits: {
      async insert() {
        return { data: { id: 'edit-2' } };
      },
      async validate() {},
      bundles: {
        async upload() {
          return { data: { versionCode: 13 } };
        },
      },
      tracks: {
        async get() {
          return { data: { track: 'production', releases: [] } };
        },
        async update(trackUpdate) {
          // This flow sends exactly one release in the track update.
          capturedRelease = trackUpdate.requestBody.releases[0] ?? null;
        },
      },
      async commit() {},
    },
  };
  const versionCode = await releaseToPlay(client, {
    app: {
      name: 'Demo',
      packageName: 'com.demo.app',
      version: '1.1.0',
      versionCode: 13,
      track: 'production',
      projectPath: '.',
      releaseNotes: { 'en-US': 'Faster startup.' },
      rolloutFraction: 0.1,
    },
    aabPath,
  });

  assert.equal(versionCode, '13');
  assert.deepEqual(capturedRelease, {
    versionCodes: ['13'],
    status: 'inProgress',
    userFraction: 0.1,
    releaseNotes: [{ language: 'en-US', text: 'Faster startup.' }],
  });
});

test('getPlayTrack opens an edit without committing and returns releases', async function track(): Promise<void> {
  const calls: string[] = [];
  const client: PlayEditClient = {
    edits: {
      async insert() {
        calls.push('insert');

        return { data: { id: 'read-edit' } };
      },
      async validate() {
        calls.push('validate');
      },
      bundles: {
        async upload() {
          calls.push('upload');

          return { data: { versionCode: 1 } };
        },
      },
      tracks: {
        async get(trackLookup) {
          calls.push('get');
          assert.equal(trackLookup.editId, 'read-edit');
          assert.equal(trackLookup.track, 'production');

          return {
            data: {
              track: 'production',
              releases: [
                {
                  versionCodes: ['12'],
                  status: 'inProgress',
                  userFraction: 0.1,
                  releaseNotes: [{ language: 'en-US', text: 'Faster startup.' }],
                },
              ],
            },
          };
        },
        async update() {
          calls.push('update');
        },
      },
      async commit() {
        calls.push('commit');
      },
    },
  };
  const status = await getPlayTrack(client, 'com.demo.app', 'production');

  assert.deepEqual(calls, ['insert', 'get']);
  assert.deepEqual(status, {
    track: 'production',
    releases: [
      {
        versionCodes: ['12'],
        status: 'inProgress',
        userFraction: 0.1,
        releaseNotes: [{ language: 'en-US', text: 'Faster startup.' }],
      },
    ],
  });
});

function rolloutClient(releases: PlayRelease[]): {
  client: PlayEditClient;
  calls: string[];
  updated: PlayRelease[];
} {
  const calls: string[] = [];
  const updated: PlayRelease[] = [];

  return {
    calls,
    updated,
    client: {
      edits: {
        async insert() {
          calls.push('insert');

          return { data: { id: 'rollout-edit' } };
        },
        async validate() {
          calls.push('validate');
        },
        bundles: {
          async upload() {
            return { data: {} };
          },
        },
        tracks: {
          async get() {
            calls.push('get');

            return { data: { track: 'production', releases } };
          },
          async update(trackUpdate) {
            calls.push('update');
            updated.push(...trackUpdate.requestBody.releases);
          },
        },
        async commit() {
          calls.push('commit');
        },
      },
    },
  };
}

test('setPlayRollout halts the active staged release and commits', async function halt(): Promise<void> {
  const fixture = rolloutClient([
    { versionCodes: ['12'], status: 'inProgress', userFraction: 0.05 },
    { versionCodes: ['11'], status: 'completed' },
  ]);
  const status = await setPlayRollout(fixture.client, {
    packageName: 'com.demo.app',
    track: 'production',
    status: 'halted',
  });

  assert.deepEqual(fixture.calls, ['insert', 'get', 'update', 'validate', 'commit']);
  assert.deepEqual(fixture.updated, [
    { versionCodes: ['12'], status: 'halted', userFraction: 0.05 },
    { versionCodes: ['11'], status: 'completed' },
  ]);
  assert.equal(status.releases[0]?.status, 'halted');
});

test('setPlayRollout resumes a halted staged release at its fraction', async function resume(): Promise<void> {
  const fixture = rolloutClient([{ versionCodes: ['12'], status: 'halted', userFraction: 0.1 }]);
  await setPlayRollout(fixture.client, {
    packageName: 'com.demo.app',
    track: 'production',
    status: 'resume',
  });

  assert.deepEqual(fixture.updated, [
    { versionCodes: ['12'], status: 'inProgress', userFraction: 0.1 },
  ]);
});
