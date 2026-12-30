// Uploads files to App Store Connect using the parts Apple reserves: one IPA per
// build, and the parts of any other reserved file such as a screenshot.

import { createHash } from 'node:crypto';
import { open, readFile, stat } from 'node:fs/promises';
import { basename } from 'node:path';
import { setTimeout } from 'node:timers/promises';

import { findBuildUploadFailure } from '#src/apple/build-upload-failure';
import { findBuild } from '#src/apple/builds';
import type { AppleRequestClient } from '#src/apple/client';
import { type AppleResource, pickCreatedResource } from '#src/apple/documents';
import { pickErrorMessage, pickFields, requireFields, pickString } from '#src/unknown-fields';

const BUILD_POLL_INTERVAL_MILLISECONDS = 5000;
// One check every 5 seconds for about 30 minutes.
const BUILD_POLL_ATTEMPTS = 360;
// A dropped connection may fail a few checks before it comes back.
const FAILED_CHECKS_LIMIT = 5;
// Apple throttles upload parts, so at most this many go up together.
const UPLOAD_PARTS_PER_BATCH = 4;
// A failed part gets two more tries, after the same waits as the other requests to Apple.
const PART_RETRY_WAITS_MILLISECONDS = [1000, 2000];

export interface UploadOperation {
  url: string;
  method: string;
  offset: number;
  length: number;
  headers: Record<string, string>;
}

export interface IpaUploadRequest {
  appId: string;
  bundleId: string;
  version: string;
  buildNumber: number;
  ipaPath: string;
}

export interface IpaUploadDependencies {
  fetchImpl?: typeof fetch;
  sleep?: (milliseconds: number) => Promise<void>;
  pollAttempts?: number;
  pollIntervalMilliseconds?: number;
}

export interface ProcessedBuild {
  id: string;
  version: string;
}

/**
 * Returns the id of the build upload, which waitForBuild needs.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-builduploads
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-builduploadfiles
 * @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-builduploadfiles-_id_
 */
export async function uploadIpa(
  client: AppleRequestClient,
  uploadRequest: IpaUploadRequest,
  dependencies: IpaUploadDependencies = {},
): Promise<string> {
  const created = await client.request('POST', '/buildUploads', {
    data: {
      type: 'buildUploads',
      attributes: {
        cfBundleShortVersionString: uploadRequest.version,
        cfBundleVersion: String(uploadRequest.buildNumber),
        platform: 'IOS',
      },
      relationships: { app: { data: { type: 'apps', id: uploadRequest.appId } } },
    },
  });
  const buildUpload = pickCreatedResource(created);
  const fileSize = (await stat(uploadRequest.ipaPath)).size;

  const reserved = await client.request('POST', '/buildUploadFiles', {
    data: {
      type: 'buildUploadFiles',
      attributes: {
        fileName: basename(uploadRequest.ipaPath),
        fileSize,
        assetType: 'ASSET',
        uti: 'com.apple.ipa',
      },
      relationships: {
        buildUpload: { data: { type: 'buildUploads', id: buildUpload.id } },
      },
    },
  });
  const reservedFile = pickCreatedResource(reserved);
  // The reservation response contains the pre-signed PUT parts for the IPA.
  const operations = pickUploadOperations(reservedFile);

  if (operations.length == 0) {
    throw new Error('App Store Connect reserved the IPA but returned no upload parts.');
  }

  const uploadFetch = dependencies.fetchImpl ?? fetch;

  await putUploadParts({
    operations,
    filePath: uploadRequest.ipaPath,
    fileSize,
    fetchImpl: uploadFetch,
    sleep: dependencies.sleep,
  });

  const checksum = createHash('md5')
    .update(await readFile(uploadRequest.ipaPath))
    .digest('hex');

  // ASC expects the MD5 value inside the Checksums.file object.
  await client.request('PATCH', `/buildUploadFiles/${reservedFile.id}`, {
    data: {
      type: 'buildUploadFiles',
      id: reservedFile.id,
      attributes: {
        uploaded: true,
        sourceFileChecksums: {
          file: { algorithm: 'MD5', hash: checksum },
        },
      },
    },
  });

  return buildUpload.id;
}

interface WaitForBuildOptions {
  client: AppleRequestClient;
  appId: string;
  version: string;
  buildNumber: number;
  /** The id uploadIpa returned. */
  buildUploadId: string;
  dependencies?: IpaUploadDependencies | undefined;
}

/** Waits until Apple has processed the uploaded build, and stops when Apple refuses it. */
export async function waitForBuild({
  client,
  appId,
  version,
  buildNumber,
  buildUploadId,
  dependencies = {},
}: WaitForBuildOptions): Promise<ProcessedBuild> {
  const interval = dependencies.pollIntervalMilliseconds ?? BUILD_POLL_INTERVAL_MILLISECONDS;
  const sleep = dependencies.sleep ?? setTimeout;
  let remainingChecks = dependencies.pollAttempts ?? BUILD_POLL_ATTEMPTS;
  let failedChecksInARow = 0;

  while (remainingChecks > 0) {
    // biome-ignore lint/performance/noAwaitInLoops: each check waits for the one before.
    const buildCheck = await checkUploadedBuild({
      client,
      appId,
      version,
      buildNumber,
      buildUploadId,
    });

    switch (buildCheck.outcome) {
      case 'ready':
        return { id: buildCheck.buildId, version };
      case 'refused':
        throw new Error(buildCheck.reason);
      case 'processing':
        failedChecksInARow = 0;
        break;
      case 'check-failed':
        failedChecksInARow += 1;

        if (failedChecksInARow == FAILED_CHECKS_LIMIT) {
          const problem = pickErrorMessage(buildCheck.error);

          throw new Error(
            `The build is uploaded, but launch cannot check it. Look in App Store Connect before you upload again. ${problem}`,
            { cause: buildCheck.error },
          );
        }

        break;
    }

    await sleep(interval);
    remainingChecks -= 1;
  }

  throw new Error(
    'The build is uploaded, but Apple is still processing it. Look in App Store Connect before you upload again.',
  );
}

type UploadedBuildCheck =
  | { outcome: 'ready'; buildId: string }
  | { outcome: 'refused'; reason: string }
  | { outcome: 'processing' }
  | { outcome: 'check-failed'; error: unknown };

/** One look at the uploaded build. A connection problem is an outcome, so the wait can go on. */
async function checkUploadedBuild({
  client,
  appId,
  version,
  buildNumber,
  buildUploadId,
}: WaitForBuildOptions): Promise<UploadedBuildCheck> {
  try {
    const processedBuild = await findBuild({ client, appId, version, buildNumber });

    if (processedBuild != null) {
      return { outcome: 'ready', buildId: processedBuild.id };
    }

    const uploadFailure = await findBuildUploadFailure(client, buildUploadId);

    if (uploadFailure != null) {
      return { outcome: 'refused', reason: uploadFailure };
    }

    return { outcome: 'processing' };
  } catch (error) {
    return { outcome: 'check-failed', error };
  }
}

interface PutUploadPartsOptions {
  operations: readonly UploadOperation[];
  filePath: string;
  fileSize: number;
  fetchImpl: typeof fetch;
  sleep?: ((milliseconds: number) => Promise<void>) | undefined;
}

export async function putUploadParts({
  operations,
  filePath,
  fileSize,
  fetchImpl,
  sleep = setTimeout,
}: PutUploadPartsOptions): Promise<void> {
  for (let start = 0; start < operations.length; start += UPLOAD_PARTS_PER_BATCH) {
    const batch = operations.slice(start, start + UPLOAD_PARTS_PER_BATCH);

    // Only one batch is sent at a time.
    // biome-ignore lint/performance/noAwaitInLoops: upload batches are intentionally sequential.
    await Promise.all(
      batch.map(function put(operation) {
        return putChunk({ operation, filePath, fileSize, fetchImpl, sleep });
      }),
    );
  }
}

interface PutChunkOptions {
  operation: UploadOperation;
  filePath: string;
  fileSize: number;
  fetchImpl: typeof fetch;
  sleep: (milliseconds: number) => Promise<void>;
}

/** Sends one part of the file, and sends it again when the problem may pass by itself. */
async function putChunk({
  operation,
  filePath,
  fileSize,
  fetchImpl,
  sleep,
}: PutChunkOptions): Promise<void> {
  let length = operation.length;

  // A zero length means "send the rest of the file from this offset".
  if (operation.length == 0) {
    length = fileSize - operation.offset;
  }

  const chunk = await readFileRange(filePath, operation.offset, length);
  let partUpload = await tryPartUpload(operation, chunk, fetchImpl);

  for (const retryWait of PART_RETRY_WAITS_MILLISECONDS) {
    if (partUpload.outcome != 'try-again') {
      break;
    }

    // biome-ignore lint/performance/noAwaitInLoops: each try waits for the one before.
    await sleep(retryWait);
    partUpload = await tryPartUpload(operation, chunk, fetchImpl);
  }

  if (partUpload.outcome != 'uploaded') {
    throw new Error(partUpload.problem);
  }
}

type PartUpload =
  | { outcome: 'uploaded' }
  | { outcome: 'try-again'; problem: string }
  | { outcome: 'refused'; problem: string };

/** One try. The upload address holds an access key, so it never goes into the problem text. */
async function tryPartUpload(
  operation: UploadOperation,
  chunk: Buffer,
  fetchImpl: typeof fetch,
): Promise<PartUpload> {
  let partUploadReply: Response;

  try {
    partUploadReply = await fetchImpl(operation.url, {
      method: operation.method,
      headers: operation.headers,
      body: chunk,
    });
  } catch (error) {
    const connectionProblem = pickConnectionProblem(error);

    return {
      outcome: 'try-again',
      problem: `Could not upload a file part to Apple (${connectionProblem}).`,
    };
  }

  if (partUploadReply.ok) {
    return { outcome: 'uploaded' };
  }

  const status = partUploadReply.status;
  const problem = `App Store Connect file part upload failed (${String(status)}).`;

  if (status == 429 || status >= 500) {
    return { outcome: 'try-again', problem };
  }

  return { outcome: 'refused', problem };
}

/**
 * Only the short code of a failed fetch, such as ECONNRESET. Its message can hold the whole address.
 * @see https://nodejs.org/api/errors.html#errorcode
 */
function pickConnectionProblem(error: unknown): string {
  const unknownProblem = 'connection problem';

  if (!(error instanceof Error)) {
    return unknownProblem;
  }

  // fetch puts the network error, the one with the code, in the cause of its own error.
  const networkError = error.cause;
  const hasErrorCode =
    networkError instanceof Error && 'code' in networkError && typeof networkError.code == 'string';

  if (!hasErrorCode) {
    return unknownProblem;
  }

  return String(networkError.code);
}

async function readFileRange(filePath: string, offset: number, length: number): Promise<Buffer> {
  const file = await open(filePath, 'r');
  const chunk = Buffer.alloc(length);

  try {
    await file.read(chunk, 0, length, offset);
  } finally {
    await file.close();
  }

  return chunk;
}

export function pickUploadOperations(resource: AppleResource): UploadOperation[] {
  const candidate = resource.attributes?.['uploadOperations'];

  if (!Array.isArray(candidate)) {
    return [];
  }

  return candidate.map(parseUploadOperation);
}

function parseUploadOperation(candidate: unknown): UploadOperation {
  const fields = requireFields(candidate, 'App Store Connect upload part');
  const url = pickString(fields, 'url');

  if (url == null) {
    throw new Error('App Store Connect returned an upload part with no URL.');
  }

  return {
    url,
    method: pickString(fields, 'method') ?? 'PUT',
    offset: pickNumber(fields['offset']) ?? 0,
    length: pickNumber(fields['length']) ?? 0,
    headers: parseUploadHeaders(fields['requestHeaders']),
  };
}

function parseUploadHeaders(candidate: unknown): Record<string, string> {
  const headers: Record<string, string> = {};

  if (!Array.isArray(candidate)) {
    return headers;
  }

  for (const header of candidate) {
    const headerFields = pickFields(header);

    if (headerFields == null) {
      continue;
    }

    const headerName = pickString(headerFields, 'name');
    const headerSetting = pickString(headerFields, 'value');
    const hasCompleteHeader = headerName != null && headerSetting != null;

    if (hasCompleteHeader) {
      headers[headerName] = headerSetting;
    }
  }

  return headers;
}

function pickNumber(candidate: unknown): number | null {
  if (typeof candidate == 'number') {
    return candidate;
  }

  return null;
}
