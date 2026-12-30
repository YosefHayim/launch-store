import assert from 'node:assert/strict';

import type { PlayEditClient, PlayRelease } from '#src/google-play/client';

interface PlayTrackUpdate {
  track: string;
  releases: PlayRelease[];
}

interface FakePlay {
  client: PlayEditClient;
  /** What launch asked Google Play for, in order, such as "get internal". */
  calls: string[];
  trackUpdates: PlayTrackUpdate[];
}

const OPEN_EDIT_ID = 'edit-1';

/**
 * A Google Play account with one open edit, where every track you read has these releases.
 * A test that needs another answer replaces that one call on the client.
 */
export function createFakePlayClient(releases: unknown[]): FakePlay {
  const calls: string[] = [];
  const trackUpdates: PlayTrackUpdate[] = [];

  const client: PlayEditClient = {
    edits: {
      async insert() {
        calls.push('insert');

        return { data: { id: OPEN_EDIT_ID } };
      },
      async validate({ editId }) {
        assert.equal(editId, OPEN_EDIT_ID);
        calls.push('validate');
      },
      async commit({ editId }) {
        assert.equal(editId, OPEN_EDIT_ID);
        calls.push('commit');
      },
      bundles: {
        async list({ editId }) {
          assert.equal(editId, OPEN_EDIT_ID);
          calls.push('list bundles');

          return { data: {} };
        },
        async upload({ editId }) {
          assert.equal(editId, OPEN_EDIT_ID);
          calls.push('upload bundle');

          return { data: {} };
        },
      },
      deobfuscationfiles: {
        async upload({ editId, deobfuscationFileType, apkVersionCode }) {
          assert.equal(editId, OPEN_EDIT_ID);
          calls.push(`upload ${deobfuscationFileType} for ${apkVersionCode}`);
        },
      },
      tracks: {
        async list({ editId }) {
          assert.equal(editId, OPEN_EDIT_ID);
          calls.push('list tracks');

          return { data: { tracks: [] } };
        },
        async get({ editId, track }) {
          assert.equal(editId, OPEN_EDIT_ID);
          calls.push(`get ${track}`);

          return { data: { track, releases } };
        },
        async update({ editId, track, requestBody }) {
          assert.equal(editId, OPEN_EDIT_ID);
          calls.push(`update ${track}`);
          trackUpdates.push({ track, releases: requestBody.releases });
        },
      },
    },
  };

  return { client, calls, trackUpdates };
}
