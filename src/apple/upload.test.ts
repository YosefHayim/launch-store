import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { requireFields, pickString } from '#src/unknown-fields';
import type { AppleDocument } from '#src/apple/documents';
import type { AppleRequestClient } from '#src/apple/client';
import { uploadIpa, waitForBuild } from '#src/apple/upload';

test('uploadIpa sends reserved chunks and commits the checksum', async function upload(): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'launch-upload-'));
  const ipaPath = join(directory, 'app.ipa');
  const bytes = Buffer.from('hello world', 'utf8');
  await writeFile(ipaPath, bytes);
  const uploaded: { part: string; bytes: Buffer }[] = [];
  let commitDocument: Record<string, unknown> | null = null;
  const client: AppleRequestClient = {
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

  const buildUploadId = await uploadIpa(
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

  assert.equal(buildUploadId, 'build-upload');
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

const processingUpload: AppleDocument = {
  data: { id: 'upload-1', attributes: { state: { state: 'PROCESSING' } } },
};

/** An App Store Connect whose build is ready after the given number of checks. */
function createProcessingStore(
  checksUntilReady: number,
  buildUpload: AppleDocument,
): AppleRequestClient {
  let buildChecks = 0;

  return {
    async request(_method: string, path: string): Promise<AppleDocument> {
      if (path.startsWith('/buildUploads/upload-1?')) {
        return buildUpload;
      }

      buildChecks += 1;

      if (buildChecks < checksUntilReady) {
        return { data: [] };
      }

      return { data: [{ id: 'build-1', attributes: { processingState: 'VALID' } }] };
    },
  };
}

async function waitForUploadedBuild(client: AppleRequestClient, waits: number[]) {
  return waitForBuild({
    client,
    appId: 'app-1',
    version: '1.0.0',
    buildNumber: 1,
    buildUploadId: 'upload-1',
    dependencies: {
      async sleep(milliseconds) {
        waits.push(milliseconds);
      },
    },
  });
}

test('an uploaded build is waited for until Apple has processed it', async function waitUntilReady(): Promise<void> {
  const waits: number[] = [];
  const build = await waitForUploadedBuild(createProcessingStore(3, processingUpload), waits);

  assert.equal(build.id, 'build-1');
  assert.equal(waits.length, 2);
});

test('a build Apple still processes after 30 minutes ends the wait', async function stopWaiting(): Promise<void> {
  const waits: number[] = [];
  const neverReadyStore = createProcessingStore(Number.POSITIVE_INFINITY, processingUpload);

  await assert.rejects(waitForUploadedBuild(neverReadyStore, waits), {
    message:
      'The build is uploaded, but Apple is still processing it. Look in App Store Connect before you upload again.',
  });

  const waitedMilliseconds = waits.reduce(function addWait(total, wait) {
    return total + wait;
  }, 0);

  assert.equal(waitedMilliseconds, 30 * 60 * 1000);
});

/** An App Store Connect that cannot be reached for the given number of checks, then has the build. */
function createUnreachableStore(unreachableChecks: number): AppleRequestClient {
  let checks = 0;

  return {
    async request(): Promise<AppleDocument> {
      checks += 1;

      if (checks <= unreachableChecks) {
        throw new Error('fetch failed');
      }

      return { data: [{ id: 'build-1', attributes: { processingState: 'VALID' } }] };
    },
  };
}

test('a short connection problem does not end the wait', async function reconnect(): Promise<void> {
  const build = await waitForUploadedBuild(createUnreachableStore(4), []);

  assert.equal(build.id, 'build-1');
});

test('a lasting connection problem ends the wait and says the build is uploaded', async function unreachable(): Promise<void> {
  const waits: number[] = [];

  await assert.rejects(waitForUploadedBuild(createUnreachableStore(5), waits), {
    message:
      'The build is uploaded, but launch cannot check it. Look in App Store Connect before you upload again. fetch failed',
  });
  assert.equal(waits.length, 4);
});

test('connection problems far apart do not add up', async function separateProblems(): Promise<void> {
  let checks = 0;
  const unsteadyStore: AppleRequestClient = {
    async request(_method: string, path: string): Promise<AppleDocument> {
      if (path.startsWith('/buildUploads/upload-1?')) {
        return processingUpload;
      }

      checks += 1;

      if (checks == 20) {
        return { data: [{ id: 'build-1', attributes: { processingState: 'VALID' } }] };
      }

      if (checks % 2 == 0) {
        throw new Error('fetch failed');
      }

      return { data: [] };
    },
  };
  const build = await waitForUploadedBuild(unsteadyStore, []);

  assert.equal(build.id, 'build-1');
});

test('an upload Apple rejects stops the wait and shows every reason', async function showReasons(): Promise<void> {
  const waits: number[] = [];
  const rejectedUpload: AppleDocument = {
    data: {
      id: 'upload-1',
      attributes: {
        state: {
          state: 'FAILED',
          errors: [
            { code: '90683', description: 'Missing purpose string in Info.plist.' },
            { code: '90704' },
          ],
        },
      },
    },
  };
  const rejectingStore = createProcessingStore(Number.POSITIVE_INFINITY, rejectedUpload);

  await assert.rejects(waitForUploadedBuild(rejectingStore, waits), {
    message: 'App Store Connect rejected the build: Missing purpose string in Info.plist. 90704',
  });
  assert.deepEqual(waits, []);
});

test('an upload Apple rejects without a reason points to App Store Connect', async function missingReason(): Promise<void> {
  const rejectedUpload: AppleDocument = {
    data: { id: 'upload-1', attributes: { state: { state: 'FAILED' } } },
  };
  const rejectingStore = createProcessingStore(Number.POSITIVE_INFINITY, rejectedUpload);

  await assert.rejects(waitForUploadedBuild(rejectingStore, []), {
    message:
      'App Store Connect rejected the build. Apple gave no reason; look in App Store Connect.',
  });
});

for (const processingState of ['FAILED', 'INVALID']) {
  test(`an accepted upload whose build ends as ${processingState} stops the wait`, async function buildFailed(): Promise<void> {
    const uploadWithFailedBuild: AppleDocument = {
      data: {
        id: 'upload-1',
        attributes: { state: { state: 'COMPLETE' } },
        relationships: { build: { data: { type: 'builds', id: 'build-1' } } },
      },
      included: [{ type: 'builds', id: 'build-1', attributes: { processingState } }],
    };
    const failingStore = createProcessingStore(Number.POSITIVE_INFINITY, uploadWithFailedBuild);

    await assert.rejects(waitForUploadedBuild(failingStore, []), {
      message: `App Store Connect could not process the build (${processingState}).`,
    });
  });
}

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
