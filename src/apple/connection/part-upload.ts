// Sends a file to Apple in the parts that App Store Connect reserved for it, such as an IPA or
// a screenshot.

import { open } from 'node:fs/promises';
import { setTimeout } from 'node:timers/promises';

import type { AppleResource } from '#src/apple/connection/documents';
import { pickFields, pickString, requireFields } from '#src/unknown-fields';

// Apple throttles upload parts, so at most this many go up together.
const UPLOAD_PARTS_PER_BATCH = 4;
// A failed part gets two more tries, after the same waits as the other requests to Apple.
const PART_RETRY_WAITS_MILLISECONDS = [1000, 2000];

interface UploadOperation {
  url: string;
  method: string;
  offset: number;
  length: number;
  headers: Record<string, string>;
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
