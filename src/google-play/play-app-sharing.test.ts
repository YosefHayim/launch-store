import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { uploadSharedBundle, type PlayAppSharingClient } from '#src/google-play/play-app-sharing';

async function createBundleFile(): Promise<string> {
  const bundleFolder = await mkdtemp(join(tmpdir(), 'launch-share-'));
  const aabPath = join(bundleFolder, 'app-release.aab');

  await writeFile(aabPath, 'aab');

  return aabPath;
}

test('uploadSharedBundle returns the install link Play made for the bundle', async function shareBundle(): Promise<void> {
  const aabPath = await createBundleFile();
  const uploads: string[] = [];
  const client: PlayAppSharingClient = {
    internalappsharingartifacts: {
      async uploadbundle({ packageName, media }) {
        uploads.push(`${packageName} ${media.mimeType} ${String(media.body.path)}`);

        return {
          data: {
            downloadUrl: 'https://play.google.com/apps/test/share-1',
            sha256: 'abc123',
            certificateFingerprint: null,
          },
        };
      },
    },
  };

  const sharedBundle = await uploadSharedBundle(client, { packageName: 'com.demo.app', aabPath });

  assert.deepEqual(sharedBundle, {
    downloadUrl: 'https://play.google.com/apps/test/share-1',
    sha256: 'abc123',
    certificateFingerprint: null,
  });
  assert.deepEqual(uploads, [`com.demo.app application/octet-stream ${aabPath}`]);
});

test('uploadSharedBundle fails when Play returns no download link', async function rejectMissingLink(): Promise<void> {
  const aabPath = await createBundleFile();
  const client: PlayAppSharingClient = {
    internalappsharingartifacts: {
      async uploadbundle() {
        return { data: { downloadUrl: null, sha256: null, certificateFingerprint: null } };
      },
    },
  };

  await assert.rejects(
    function shareWithoutLink() {
      return uploadSharedBundle(client, { packageName: 'com.demo.app', aabPath });
    },
    { message: `Play accepted ${aabPath} but returned no download link.` },
  );
});
