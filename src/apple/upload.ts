// Uploads files to App Store Connect using the parts Apple reserves: one IPA per
// build, and the parts of any other reserved file such as a screenshot.

import { createHash } from 'node:crypto';
import { open, readFile, stat } from 'node:fs/promises';
import { basename } from 'node:path';
import { setTimeout } from 'node:timers/promises';

import type { AppleDocument, AppleResource } from '#src/apple/documents';
import { pickCreatedResource, pickAttribute } from '#src/apple/documents';
import { pickFields, requireFields, pickString } from '#src/unknown-fields';

const BUILD_POLL_ATTEMPTS = 30;
const BUILD_POLL_INTERVAL_MILLISECONDS = 5000;
// Apple throttles upload parts, so at most this many go up together.
const UPLOAD_PARTS_PER_BATCH = 4;

export interface UploadOperation {
  url: string;
  method: string;
  offset: number;
  length: number;
  headers: Record<string, string>;
}

export interface AppleUploadClient {
  request(method: string, path: string, document?: unknown): Promise<AppleDocument>;

  /** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-builds */
  findBuild(
    appId: string,
    version: string,
    buildNumber: number | null,
  ): Promise<AppleResource | null>;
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
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-builduploads
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-builduploadfiles
 * @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-builduploadfiles-_id_
 */
export async function uploadIpa(
  client: AppleUploadClient,
  uploadRequest: IpaUploadRequest,
  dependencies: IpaUploadDependencies = {},
): Promise<void> {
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
}

interface WaitForBuildOptions {
  client: AppleUploadClient;
  appId: string;
  version: string;
  buildNumber: number;
  dependencies?: IpaUploadDependencies | undefined;
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-builds */
export async function waitForBuild({
  client,
  appId,
  version,
  buildNumber,
  dependencies = {},
}: WaitForBuildOptions): Promise<ProcessedBuild> {
  const attempts = dependencies.pollAttempts ?? BUILD_POLL_ATTEMPTS;
  const interval = dependencies.pollIntervalMilliseconds ?? BUILD_POLL_INTERVAL_MILLISECONDS;
  const sleep = dependencies.sleep ?? setTimeout;

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    // Each poll needs the previous result; parallel polling would not make sense.
    // biome-ignore lint/performance/noAwaitInLoops: polling is intentionally sequential.
    const build = await client.findBuild(appId, version, buildNumber);
    const processingStatus = pickAttribute(build, 'processingState');
    const isBuildReady = build != null && processingStatus == 'VALID';

    if (isBuildReady) {
      return { id: build.id, version };
    }

    const hasBuildFailed = processingStatus == 'FAILED' || processingStatus == 'INVALID';

    if (hasBuildFailed) {
      throw new Error(`App Store Connect could not process the build (${processingStatus}).`);
    }

    await sleep(interval);
  }

  throw new Error('Timed out waiting for App Store Connect to process the build.');
}

interface PutUploadPartsOptions {
  operations: readonly UploadOperation[];
  filePath: string;
  fileSize: number;
  fetchImpl: typeof fetch;
}

export async function putUploadParts({
  operations,
  filePath,
  fileSize,
  fetchImpl,
}: PutUploadPartsOptions): Promise<void> {
  for (let start = 0; start < operations.length; start += UPLOAD_PARTS_PER_BATCH) {
    const batch = operations.slice(start, start + UPLOAD_PARTS_PER_BATCH);

    // Only one batch is sent at a time.
    // biome-ignore lint/performance/noAwaitInLoops: upload batches are intentionally sequential.
    await Promise.all(
      batch.map(function put(operation) {
        return putChunk({ operation, filePath, fileSize, fetchImpl });
      }),
    );
  }
}

interface PutChunkOptions {
  operation: UploadOperation;
  filePath: string;
  fileSize: number;
  fetchImpl: typeof fetch;
}

async function putChunk({
  operation,
  filePath,
  fileSize,
  fetchImpl,
}: PutChunkOptions): Promise<void> {
  let length = operation.length;

  // A zero length means "send the rest of the file from this offset".
  if (operation.length == 0) {
    length = fileSize - operation.offset;
  }

  const chunk = await readFileRange(filePath, operation.offset, length);
  let partUploadReply: Response;

  try {
    partUploadReply = await fetchImpl(operation.url, {
      method: operation.method,
      headers: operation.headers,
      body: chunk,
    });
  } catch (error) {
    throw new Error(`Could not upload a file part to ${operation.url}.`, { cause: error });
  }

  if (!partUploadReply.ok) {
    throw new Error(
      `App Store Connect file part upload failed (${String(partUploadReply.status)}).`,
    );
  }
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
