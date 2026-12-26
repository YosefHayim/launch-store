import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { requireFields, pickString } from '#src/unknown-fields';
import type { AppleDocument } from '#src/apple/documents';
import { uploadIpa, waitForBuild, type AppleUploadClient } from '#src/apple/upload';

test('uploadIpa sends reserved chunks and commits the checksum', async function upload(): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'launch-upload-'));
  const ipaPath = join(directory, 'app.ipa');
  const bytes = Buffer.from('hello world', 'utf8');
  await writeFile(ipaPath, bytes);
  const uploaded: { part: string; bytes: Buffer }[] = [];
  let commitDocument: Record<string, unknown> | null = null;
  const client: AppleUploadClient = {
    async request(method: string, path: string, document?: unknown): Promise<AppleDocument> {
      const isUploadCreation = method == 'POST' && path == '/buildUploads';

      if (isUploadCreation) {
        return { data: { id: 'build-upload', attributes: {} } };
      }

      const isFileReservation = method == 'POST' && path == '/buildUploadFiles';

      if (isFileReservation) {
        return {
          data: {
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
        };
      }

      commitDocument = requireFields(document, 'commit document');

      return { data: [] };
    },
    async findBuild() {
      return null;
    },
  };
  async function fakeFetch(
    requestTarget: Parameters<typeof fetch>[0],
    init?: RequestInit,
  ): Promise<Response> {
    const isKnownUploadPartUrl = [
      'https://upload.example/one',
      'https://upload.example/two',
    ].includes(String(requestTarget));

    assert.equal(isKnownUploadPartUrl, true);
    const headers = new Headers(init?.headers);
    const isFirstPart = String(requestTarget).endsWith('one');
    let expectedHeader = 'two';

    if (isFirstPart) {
      expectedHeader = 'one';
    }

    assert.equal(headers.get('x-part') ?? 'two', expectedHeader);
    // Parallel parts finish out of order, so keep the part name for sorting.
    uploaded.push({ part: expectedHeader, bytes: readUploadPart(init?.body) });

    return new Response(null, { status: 200 });
  }

  await uploadIpa(
    client,
    {
      appId: 'app-1',
      bundleId: 'com.demo.app',
      version: '1.0.0',
      buildNumber: 1,
      ipaPath,
    },
    { fetchImpl: fakeFetch },
  );
  const committedAttributes = readCommittedAttributes(commitDocument);

  assert.equal(uploaded.length, 2);
  uploaded.sort(function byPart(left, right) {
    return left.part.localeCompare(right.part);
  });
  assert.equal(
    Buffer.concat(
      uploaded.map(function readBytes(uploadedPart) {
        return uploadedPart.bytes;
      }),
    ).toString('utf8'),
    'hello world',
  );
  assert.equal(committedAttributes['uploaded'], true);
  assert.equal(
    readCommittedChecksum(committedAttributes),
    createHash('md5').update(bytes).digest('hex'),
  );
});

test('waitForBuild polls until the build is valid', async function wait(): Promise<void> {
  let findCalls = 0;
  const client: AppleUploadClient = {
    async request(): Promise<AppleDocument> {
      return { data: [] };
    },
    async findBuild() {
      findCalls += 1;

      const isFirstPoll = findCalls == 1;

      if (isFirstPoll) {
        return { id: 'build-1', attributes: { processingState: 'PROCESSING' } };
      }

      return { id: 'build-2', attributes: { processingState: 'VALID' } };
    },
  };
  const build = await waitForBuild({
    client,
    appId: 'app-1',
    version: '1.0.0',
    buildNumber: 1,
    dependencies: {
      sleep: async function noSleep(): Promise<void> {},
    },
  });

  assert.equal(build.id, 'build-2');
  assert.equal(findCalls, 2);
});

function readUploadPart(uploadPart: RequestInit['body']): Buffer {
  const hasNoUploadPart = uploadPart == null;

  if (hasNoUploadPart) {
    throw new Error('The upload part has no body.');
  }

  const isStringPart = typeof uploadPart == 'string';

  if (isStringPart) {
    return Buffer.from(uploadPart);
  }

  const isArrayBufferPart = uploadPart instanceof ArrayBuffer;

  if (isArrayBufferPart) {
    return Buffer.from(uploadPart);
  }

  if (ArrayBuffer.isView(uploadPart)) {
    return Buffer.from(uploadPart.buffer, uploadPart.byteOffset, uploadPart.byteLength);
  }

  throw new Error('Unexpected upload body.');
}

function readCommittedAttributes(
  document: Record<string, unknown> | null,
): Record<string, unknown> {
  const hasNoCommitDocument = document == null;

  if (hasNoCommitDocument) {
    throw new Error('The commit document was not captured.');
  }

  const commitResource = requireFields(document['data'], 'commit resource');

  return requireFields(commitResource['attributes'], 'commit attributes');
}

function readCommittedChecksum(attributes: Record<string, unknown>): string {
  // The documented commit body nests the hash under sourceFileChecksums.file.
  const checksums = requireFields(attributes['sourceFileChecksums'], 'source file checksums');
  const file = requireFields(checksums['file'], 'file checksum');

  assert.equal(pickString(file, 'algorithm'), 'MD5');
  const hash = pickString(file, 'hash');

  const hasNoChecksumHash = hash == null;

  if (hasNoChecksumHash) {
    throw new Error('The commit document has no checksum hash.');
  }

  return hash;
}
