// Uploads one IPA to App Store Connect using the parts Apple reserves.

import { createHash } from 'node:crypto';
import { open, readFile, stat } from 'node:fs/promises';
import { basename } from 'node:path';

import {
  type AppleClient,
  readAttribute,
  readCreatedResource,
  type AppleDocument,
  type AppleResource,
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

  if (operations.length === 0) {
    throw new Error('App Store Connect reserved the IPA but returned no upload parts.');
  }

  await putAllChunks(operations, input.ipaPath, fileSize, dependencies.fetchImpl ?? fetch);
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

    if (build != null && state === 'VALID') {
      return { id: build.id, version };
    }

    if (state === 'FAILED' || state === 'INVALID') {
      throw new Error(`App Store Connect could not process the build (${state}).`);
    }

    if (attempt >= attempts) {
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
    if (start >= operations.length) {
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
  const length = operation.length === 0 ? fileSize - operation.offset : operation.length;
  const chunk = await readFileRange(ipaPath, operation.offset, length);
  let reply: Response;

  try {
    reply = await fetchImpl(operation.url, {
      method: operation.method,
      headers: operation.headers,
      body: chunk,
    });
  } catch (error) {
    throw new Error(`Could not upload a build part to ${operation.url}.`, { cause: error });
  }

  if (!reply.ok) {
    throw new Error(`App Store Connect build part upload failed (${String(reply.status)}).`);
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
  if (typeof entry !== 'object' || entry === null) {
    throw new Error('App Store Connect returned an invalid upload part.');
  }

  const record = entry as Record<string, unknown>;
  const url = record['url'];

  if (typeof url !== 'string' || url.length === 0) {
    throw new Error('App Store Connect returned an upload part with no URL.');
  }

  return {
    url,
    method: readText(record['method']) ?? 'PUT',
    offset: readNumber(record['offset']) ?? 0,
    length: readNumber(record['length']) ?? 0,
    headers: readHeaders(record['requestHeaders']),
  };
}

function readHeaders(candidate: unknown): Record<string, string> {
  const headers: Record<string, string> = {};

  if (!Array.isArray(candidate)) {
    return headers;
  }

  candidate.forEach(function collect(header) {
    if (typeof header !== 'object' || header === null) {
      return;
    }

    const record = header as Record<string, unknown>;
    const name = readText(record['name']);
    const value = readText(record['value']);

    if (name != null && value != null) {
      headers[name] = value;
    }
  });

  return headers;
}

function readText(candidate: unknown): string | null {
  return typeof candidate === 'string' && candidate.length > 0 ? candidate : null;
}

function readNumber(candidate: unknown): number | null {
  return typeof candidate === 'number' ? candidate : null;
}

function sleepMilliseconds(milliseconds: number): Promise<void> {
  return new Promise(function settle(resolve) {
    setTimeout(resolve, milliseconds);
  });
}

// Keeps the document type in this module's public surface for tests that stub request().
export type UploadDocument = AppleDocument;
