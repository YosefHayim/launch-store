// Uploads one IPA to App Store Connect using the parts Apple reserves.

import { createHash } from 'node:crypto';
import { open, readFile, stat } from 'node:fs/promises';
import { basename } from 'node:path';

import {
  type AppleClient,
  type AppleDocument,
  type AppleResource,
  readAttribute,
  readCreatedResource,
} from './client.ts';

interface UploadOperation {
  url: string;
  method: string;
  offset: number;
  length: number;
  headers: Record<string, string>;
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

export async function uploadIpa(
  client: AppleClient,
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
  const operations = readUploadOperations(reservedFile);
  const hasOperations = operations.length > 0;

  if (!hasOperations) {
    throw new Error('App Store Connect reserved the IPA but returned no upload parts.');
  }

  const uploadFetch = dependencies.fetchImpl ?? fetch;

  await putAllChunks(operations, input.ipaPath, fileSize, uploadFetch);

  const checksum = createHash('md5')
    .update(await readFile(input.ipaPath))
    .digest('hex');

  await client.request('PATCH', `/buildUploadFiles/${reservedFile.id}`, {
    data: {
      type: 'buildUploadFiles',
      id: reservedFile.id,
      attributes: { uploaded: true, sourceFileChecksum: checksum },
    },
  });
}

export async function waitForBuild(
  client: AppleClient,
  appId: string,
  version: string,
  buildNumber: number,
  dependencies: UploadDependencies = {},
): Promise<ProcessedBuild> {
  const attempts = dependencies.pollAttempts ?? 30;
  const interval = dependencies.pollIntervalMilliseconds ?? 5000;
  const sleep = dependencies.sleep ?? sleepMilliseconds;

  async function poll(attempt: number): Promise<ProcessedBuild> {
    const build = await client.findBuild(appId, version, buildNumber);
    const state = build == null ? null : readAttribute(build, 'processingState');
    const isReady = build != null && state == 'VALID';
    const isRejected = isRejectedState(state);
    const isTimedOut = attempt >= attempts;

    if (isReady) {
      return { id: build.id, version };
    }

    if (isRejected) {
      throw new Error(`App Store Connect could not process the build (${state}).`);
    }

    if (isTimedOut) {
      throw new Error('Timed out waiting for App Store Connect to process the build.');
    }

    await sleep(interval);

    return poll(attempt + 1);
  }

  return poll(0);
}

async function putAllChunks(
  operations: readonly UploadOperation[],
  ipaPath: string,
  fileSize: number,
  fetchImpl: typeof fetch,
): Promise<void> {
  async function putBatch(start: number): Promise<void> {
    const isDone = start >= operations.length;

    if (isDone) {
      return;
    }

    const batch = operations.slice(start, start + 4);

    await Promise.all(
      batch.map(function put(operation) {
        return putChunk(operation, ipaPath, fileSize, fetchImpl);
      }),
    );

    return putBatch(start + 4);
  }

  return putBatch(0);
}

async function putChunk(
  operation: UploadOperation,
  ipaPath: string,
  fileSize: number,
  fetchImpl: typeof fetch,
): Promise<void> {
  const isLastChunk = operation.length == 0;
  const length = isLastChunk ? fileSize - operation.offset : operation.length;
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
  const isValid = Array.isArray(candidate);

  if (!isValid) {
    return [];
  }

  return candidate.map(readUploadOperation);
}

function readUploadOperation(entry: unknown): UploadOperation {
  if (typeof entry != 'object') {
    throw new Error('App Store Connect returned an invalid upload part.');
  }

  if (entry == null) {
    throw new Error('App Store Connect returned an invalid upload part.');
  }

  const fields = entry as Record<string, unknown>;
  const url = fields['url'];

  if (typeof url != 'string') {
    throw new Error('App Store Connect returned an upload part with no URL.');
  }

  if (url.length == 0) {
    throw new Error('App Store Connect returned an upload part with no URL.');
  }

  return {
    url,
    method: readText(fields['method']) ?? 'PUT',
    offset: readNumber(fields['offset']) ?? 0,
    length: readNumber(fields['length']) ?? 0,
    headers: readHeaders(fields['requestHeaders']),
  };
}

function readHeaders(candidate: unknown): Record<string, string> {
  const headers: Record<string, string> = {};
  const isValid = Array.isArray(candidate);

  if (!isValid) {
    return headers;
  }

  candidate.forEach(function collect(header) {
    if (typeof header != 'object') {
      return;
    }

    if (header == null) {
      return;
    }

    const fields = header as Record<string, unknown>;
    const name = readText(fields['name']);
    const value = readText(fields['value']);

    if (name == null) {
      return;
    }

    if (value == null) {
      return;
    }

    headers[name] = value;
  });

  return headers;
}

function isRejectedState(state: string | null): boolean {
  if (state == 'FAILED') {
    return true;
  }

  if (state == 'INVALID') {
    return true;
  }

  return false;
}

function readText(candidate: unknown): string | null {
  if (typeof candidate != 'string') {
    return null;
  }

  if (candidate.length == 0) {
    return null;
  }

  return candidate;
}

function readNumber(candidate: unknown): number | null {
  const isNumber = typeof candidate == 'number';

  return isNumber ? candidate : null;
}

function sleepMilliseconds(milliseconds: number): Promise<void> {
  return new Promise(function settle(resolve) {
    setTimeout(resolve, milliseconds);
  });
}

// Keeps the document type in this module's public surface for tests that stub request().
export type UploadDocument = AppleDocument;
