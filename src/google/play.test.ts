import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { releaseToPlay, type PlayEditClient } from './play.ts';

test('releaseToPlay uploads the bundle and updates the track', async function release(): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'launch-play-'));
  const aabPath = join(directory, 'app.aab');
  await writeFile(aabPath, 'aab');
  const calls: string[] = [];
  const captured: { request?: { releases: { versionCodes: string[]; status: string }[] } } = {};
  const client: PlayEditClient = {
    edits: {
      async insert() {
        calls.push('insert');

        return { data: { id: 'edit-1' } };
      },
      bundles: {
        async upload(params) {
          calls.push('upload');
          assert.equal(params.editId, 'edit-1');

          return { data: { versionCode: 12 } };
        },
      },
      tracks: {
        async update(params) {
          calls.push('update');
          captured.request = params.requestBody;
        },
      },
      async commit() {
        calls.push('commit');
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
    serviceAccountJson: '{}',
  });

  assert.equal(versionCode, '12');
  assert.deepEqual(calls, ['insert', 'upload', 'update', 'commit']);
  assert.deepEqual(captured.request?.releases, [{ versionCodes: ['12'], status: 'completed' }]);
});
