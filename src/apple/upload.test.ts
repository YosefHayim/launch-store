import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import type { AppleClient, AppleDocument } from './client.ts';
import { uploadIpa, waitForBuild } from './upload.ts';

test('uploadIpa sends reserved chunks and commits the checksum', async function upload(): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'launch-upload-'));
  const ipaPath = join(directory, 'app.ipa');
  const bytes = Buffer.from('hello world', 'utf8');
  await writeFile(ipaPath, bytes);
  const uploaded: Buffer[] = [];
  let commitDocument: Record<string, unknown> | null = null;
  const client = {
    async request(method: string, path: string, document?: unknown): Promise<AppleDocument> {
      if (method == 'POST' && path == '/buildUploads') {
        return { data: [{ id: 'build-upload', attributes: {} }] };
      }

      if (method == 'POST' && path == '/buildUploadFiles') {
        return {
          data: [
            {
              id: 'build-file',
              attributes: {
                uploadOperations: [
                  {
                    url: 'https://upload.example/one',
                    method: 'PUT',
                    offset: 0,
                    length: 5,
                    requestHeaders: [{ name: 'x-part', value: 'one' }],
                  },
                  {
                    url: 'https://upload.example/two',
                    method: 'PUT',
                    offset: 5,
                    length: 6,
                    requestHeaders: [],
                  },
                ],
              },
            },
          ],
        };
      }

      commitDocument = document as Record<string, unknown>;

      return { data: [] };
    },
  } as unknown as AppleClient;
  const fetchImpl = async function fakeFetch(input, init) {
    const isUploadPartUrl = ['https://upload.example/one', 'https://upload.example/two'].includes(
      String(input),
    );

    assert.equal(isUploadPartUrl, true);
    const headers = init?.headers as Record<string, string>;
    assert.equal(headers['x-part'] ?? 'two', String(input).endsWith('one') ? 'one' : 'two');
    uploaded.push(Buffer.from(init?.body as Uint8Array));

    return new Response(null, { status: 200 });
  } as typeof fetch;
  await uploadIpa(
    client,
    {
      appId: 'app-1',
      bundleId: 'com.demo.app',
      version: '1.0.0',
      buildNumber: 1,
      ipaPath,
    },
    { fetchImpl },
  );
  const committedAttributes = (commitDocument?.['data'] as unknown as Record<string, unknown>)?.[
    'attributes'
  ] as Record<string, unknown>;

  assert.equal(uploaded.length, 2);
  assert.equal(Buffer.concat(uploaded).toString('utf8'), 'hello world');
  assert.equal(committedAttributes['uploaded'], true);
  assert.equal(
    committedAttributes['sourceFileChecksum'],
    createHash('md5').update(bytes).digest('hex'),
  );
});

test('waitForBuild polls until the build is valid', async function wait(): Promise<void> {
  let findCalls = 0;
  const client = {
    async findBuild() {
      findCalls += 1;

      return findCalls == 1
        ? { id: 'build-1', attributes: { processingState: 'PROCESSING' } }
        : { id: 'build-2', attributes: { processingState: 'VALID' } };
    },
  } as unknown as AppleClient;
  const build = await waitForBuild(client, 'app-1', '1.0.0', 1, {
    sleep: async function noSleep(): Promise<void> {},
  });

  assert.equal(build.id, 'build-2');
  assert.equal(findCalls, 2);
});
