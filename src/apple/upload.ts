// Uploads one IPA to App Store Connect using the parts Apple reserves.

import { createHash } from 'node:crypto';
import { open, readFile, stat } from 'node:fs/promises';
import { basename } from 'node:path';

import type { AppleDocument, AppleResource } from './client.ts';
import { readCreatedResource, readAttribute } from './client.ts';
import { readObject, readText } from '../unknown-fields.ts';

interface UploadOperation {
  url: string;
  method: string;
  offset: number;
  length: number;
  headers: Record<string, string>;
}

export interface AppleUploadClient {
  request(method: string, path: string, document?: unknown): Promise<AppleDocument>;

  /** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-builds */
  findBuild(appId: string, version: string, buildNumber: number): Promise<AppleResource | null>;
}

export interface UploadIosBuildInput {
  appId: string;
  bundleId: string;
  version: string;
  buildNumber: number;
  ipaPath: string;
}

export interface UploadDependencies {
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
  input: UploadIosBuildInput,
  dependencies: UploadDependencies = {},
): Promise<void> {
  const created = await client.request('POST', '/buildUploads', {
    data: {
      type: 'buildUploads',
      attributes: {
        cfBundleShortVersionString: input.version,
        cfBundleVersion: String(input.buildNumber),
        platform: 'IOS',
      },
      relationships: { app: { data: { type: 'apps', id: input.appId } } },
    },
  });
  const buildUpload = readCreatedResource(created);
  const fileSize = (await stat(input.ipaPath)).size;

  const reserved = await client.request('POST', '/buildUploadFiles', {
    data: {
      type: 'buildUploadFiles',
      attributes: {
        fileName: basename(input.ipaPath),
        fileSize,
        assetType: 'ASSET',
        uti: 'com.apple.ipa',
      },
      relationships: {
        buildUpload: { data: { type: 'buildUploads', id: buildUpload.id } },
      },
    },
  });
  const reservedFile = readCreatedResource(reserved);
  // The reservation response contains the pre-signed PUT parts for the IPA.
  const operations = readUploadOperations(reservedFile);

  if (operations.length == 0) {
    throw new Error('App Store Connect reserved the IPA but returned no upload parts.');
  }

  const uploadFetch = dependencies.fetchImpl ?? fetch;

  await putAllChunks(operations, input.ipaPath, fileSize, uploadFetch);

  const checksum = createHash('md5')
    .update(await readFile(input.ipaPath))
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

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-builds */
export async function waitForBuild(
  client: AppleUploadClient,
  appId: string,
  version: string,
  buildNumber: number,
  dependencies: UploadDependencies = {},
): Promise<ProcessedBuild> {
  const attempts = dependencies.pollAttempts ?? 30;
  const interval = dependencies.pollIntervalMilliseconds ?? 5000;
  const sleep = dependencies.sleep ?? sleepMilliseconds;

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    // Each poll needs the previous result; parallel polling would not make sense.
    // biome-ignore lint/performance/noAwaitInLoops: polling is intentionally sequential.
    const build = await client.findBuild(appId, version, buildNumber);
    const state = build == null ? null : readAttribute(build, 'processingState');

    if (build != null && state == 'VALID') {
      return { id: build.id, version };
    }

    if (state == 'FAILED' || state == 'INVALID') {
      throw new Error(`App Store Connect could not process the build (${state}).`);
    }

    await sleep(interval);
  }

  throw new Error('Timed out waiting for App Store Connect to process the build.');
}

async function putAllChunks(
  operations: readonly UploadOperation[],
  ipaPath: string,
  fileSize: number,
  fetchImpl: typeof fetch,
): Promise<void> {
  for (let start = 0; start < operations.length; start += 4) {
    const batch = operations.slice(start, start + 4);

    // Apple throttles upload parts, so only one batch is sent at a time.
    // biome-ignore lint/performance/noAwaitInLoops: upload batches are intentionally sequential.
    await Promise.all(
      batch.map(function put(operation) {
        return putChunk(operation, ipaPath, fileSize, fetchImpl);
      }),
    );
  }
}

async function putChunk(
  operation: UploadOperation,
  ipaPath: string,
  fileSize: number,
  fetchImpl: typeof fetch,
): Promise<void> {
  // A zero length means "send the rest of the file from this offset".
  const length = operation.length == 0 ? fileSize - operation.offset : operation.length;
  const chunk = await readFileRange(ipaPath, operation.offset, length);
  let uploadResult: Response;

  try {
    uploadResult = await fetchImpl(operation.url, {
      method: operation.method,
      headers: operation.headers,
      body: chunk,
    });
  } catch (error) {
    throw new Error(`Could not upload a build part to ${operation.url}.`, { cause: error });
  }

  if (!uploadResult.ok) {
    throw new Error(`App Store Connect build part upload failed (${String(uploadResult.status)}).`);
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

function readUploadOperations(resource: AppleResource): UploadOperation[] {
  const candidate = resource.attributes['uploadOperations'];

  if (!Array.isArray(candidate)) {
    return [];
  }

  return candidate.map(readUploadOperation);
}

function readUploadOperation(entry: unknown): UploadOperation {
  const fields = readObject(entry, 'App Store Connect upload part');
  const url = fields['url'];

  if (typeof url != 'string' || url.length == 0) {
    throw new Error('App Store Connect returned an upload part with no URL.');
  }

  return {
    url,
    method: readText(fields, 'method') ?? 'PUT',
    offset: readNumber(fields['offset']) ?? 0,
    length: readNumber(fields['length']) ?? 0,
    headers: readHeaders(fields['requestHeaders']),
  };
}

function readHeaders(candidate: unknown): Record<string, string> {
  const headers: Record<string, string> = {};

  if (!Array.isArray(candidate)) {
    return headers;
  }

  candidate.forEach(function collect(header) {
    if (header == null || typeof header != 'object' || Array.isArray(header)) {
      return;
    }

    const fields = readObject(header, 'App Store Connect upload header');
    const name = readText(fields, 'name');
    const value = readText(fields, 'value');

    if (name == null || value == null) {
      return;
    }

    headers[name] = value;
  });

  return headers;
}

function readNumber(candidate: unknown): number | null {
  if (typeof candidate != 'number') {
    return null;
  }

  return candidate;
}

function sleepMilliseconds(milliseconds: number): Promise<void> {
  return new Promise(function settle(resolve) {
    setTimeout(resolve, milliseconds);
  });
}
