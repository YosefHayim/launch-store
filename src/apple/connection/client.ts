// Sends signed requests to App Store Connect, retries them, and explains failures.

import { setTimeout } from 'node:timers/promises';
import { gunzipSync } from 'node:zlib';

import { loadAppleCredentials } from '#src/store-credentials';
import { pickFields, parseDocument, pickString } from '#src/unknown-fields';
import {
  type AppleDocument,
  type AppleResource,
  parseAppleDocument,
  pickResources,
  pickSingleResource,
  pickNextPageUrl,
} from '#src/apple/connection/documents';
import {
  type AppleCredentials,
  signAppleToken,
  TOKEN_LIFETIME_SECONDS,
} from '#src/apple/connection/token';

const APPLE_API = 'https://api.appstoreconnect.apple.com/v1';

/** The newer endpoints, such as in-app purchases and Game Center, live under /v2. */
export const APPLE_API_V2 = 'https://api.appstoreconnect.apple.com/v2';

const APPLE_API_MEDIA_TYPE = 'application/vnd.api+json';

const RETRY_WAIT_LIMIT_MILLISECONDS = 10_000;

const RETRY_WAIT_STEP_MILLISECONDS = 1000;

export interface AppleClientDependencies {
  fetchImpl?: typeof fetch;
  sleep?: (milliseconds: number) => Promise<void>;
  maxRetries?: number;
}

/** Sends one request to App Store Connect. Every Apple feature needs only this. */
export interface AppleRequestClient {
  request(method: string, path: string, document?: unknown): Promise<AppleDocument>;
}

/** Downloads the gzip sales and finance reports, which are files rather than JSON documents. */
export interface AppleReportsClient {
  getReport(path: string): Promise<string>;
}

/** A refusal from App Store Connect, with the HTTP status it answered. */
export class AppleRequestError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'AppleRequestError';
    this.status = status;
  }
}

interface StoredToken {
  bearerToken: string;
  expiresAtMilliseconds: number;
}

interface SendWithRetriesOptions {
  attempt: number;
  method: string;
  pathOrUrl: string;
  init: RequestInit;
}

export class AppleClient implements AppleRequestClient, AppleReportsClient {
  private readonly credentials: AppleCredentials;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (milliseconds: number) => Promise<void>;
  private readonly maxRetries: number;
  private tokenCache: StoredToken | null = null;

  constructor(credentials: AppleCredentials, clientDependencies: AppleClientDependencies = {}) {
    this.credentials = credentials;
    this.fetchImpl = clientDependencies.fetchImpl ?? fetch;
    this.sleep = clientDependencies.sleep ?? setTimeout;
    this.maxRetries = clientDependencies.maxRetries ?? 2;
  }

  async request(method: string, path: string, document?: unknown): Promise<AppleDocument> {
    const token = await this.getBearerToken();
    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
      Accept: `${APPLE_API_MEDIA_TYPE}, application/json`,
    };
    const init: RequestInit = { method, headers };

    if (document != null) {
      headers['Content-Type'] = APPLE_API_MEDIA_TYPE;
      init.body = JSON.stringify(document);
    }

    const appleReply = await this.sendWithRetries({ attempt: 0, method, pathOrUrl: path, init });
    const hasNoDocument = appleReply.status == 204;

    if (hasNoDocument) {
      return {};
    }

    return parseAppleDocument(await appleReply.text());
  }

  /**
   * A sales or finance report. Apple sends each report as a gzip file of tab-separated lines.
   * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-salesreports
   * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-financereports
   */
  async getReport(path: string): Promise<string> {
    const token = await this.getBearerToken();
    const init: RequestInit = {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/a-gzip, application/json',
      },
    };
    const appleReply = await this.sendWithRetries({
      attempt: 0,
      method: 'GET',
      pathOrUrl: path,
      init,
    });
    const zippedReport = Buffer.from(await appleReply.arrayBuffer());

    return gunzipSync(zippedReport).toString('utf8');
  }

  private async getBearerToken(): Promise<string> {
    const cached = this.tokenCache;

    const hasFreshToken = cached != null && cached.expiresAtMilliseconds > Date.now();

    if (hasFreshToken) {
      return cached.bearerToken;
    }

    const token = signAppleToken(this.credentials);

    this.tokenCache = {
      bearerToken: token,
      expiresAtMilliseconds: Date.now() + (TOKEN_LIFETIME_SECONDS - 60) * 1000,
    };

    return token;
  }

  private async sendWithRetries({
    attempt,
    method,
    pathOrUrl,
    init,
  }: SendWithRetriesOptions): Promise<Response> {
    let url = `${APPLE_API}${pathOrUrl}`;
    const isFullUrl = pathOrUrl.startsWith('http');

    if (isFullUrl) {
      url = pathOrUrl;
    }

    let appleReply: Response;

    try {
      appleReply = await this.fetchImpl(url, init);
    } catch (error) {
      throw new Error(`App Store Connect ${method} ${pathOrUrl} failed.`, { cause: error });
    }

    if (!appleReply.ok) {
      const detail = await appleReply.text();
      const status = appleReply.status;

      const canRetry = attempt < this.maxRetries && isSafeToSendAgain(method, status);

      if (canRetry) {
        await this.sleep(pickRetryDelay(appleReply.headers, attempt));

        return this.sendWithRetries({ attempt: attempt + 1, method, pathOrUrl, init });
      }

      throw new AppleRequestError(
        describeAppleFailure({ method, path: pathOrUrl, status, errorReply: detail }),
        status,
      );
    }

    return appleReply;
  }
}

/** Uses the given credentials, or the ones saved by `launch init`. */
export async function createAppleClient(
  suppliedCredentials?: AppleCredentials,
  fetchImpl?: typeof fetch,
): Promise<AppleClient> {
  const credentials = suppliedCredentials ?? (await loadAppleCredentials());

  return new AppleClient(credentials, { fetchImpl: fetchImpl ?? fetch });
}

/** Every resource of a list, following the next link until the last page. */
export async function listAllAppleResources(
  client: AppleRequestClient,
  firstPageUrl: string,
): Promise<AppleResource[]> {
  const pages = await listAllApplePages(client, firstPageUrl);

  return pages.flatMap(pickResources);
}

/** Every page of a list, for reads that also need the resources Apple includes with each page. */
export async function listAllApplePages(
  client: AppleRequestClient,
  firstPageUrl: string,
): Promise<AppleDocument[]> {
  const pages: AppleDocument[] = [];
  let pageUrl: string | null = firstPageUrl;

  while (pageUrl != null) {
    // biome-ignore lint/performance/noAwaitInLoops: each page needs the next link from the one before.
    const pageDocument = await client.request('GET', pageUrl);

    pages.push(pageDocument);
    pageUrl = pickNextPageUrl(pageDocument);
  }

  return pages;
}

/** One resource, or null when Apple does not have it. Every other refusal still stops the command. */
export async function findAppleResource(
  client: AppleRequestClient,
  path: string,
): Promise<AppleResource | null> {
  try {
    const resourceDocument = await client.request('GET', path);

    return pickSingleResource(resourceDocument);
  } catch (error) {
    if (error instanceof AppleRequestError && error.status == 404) {
      return null;
    }

    throw error;
  }
}

/** After a server error Apple may have saved a create already, so sending it again could make a second one. */
function isSafeToSendAgain(method: string, status: number): boolean {
  if (status == 429) {
    return true;
  }

  return status >= 500 && method != 'POST';
}

interface DescribeAppleFailureOptions {
  method: string;
  path: string;
  status: number;
  errorReply: string;
}

function describeAppleFailure({
  method,
  path,
  status,
  errorReply,
}: DescribeAppleFailureOptions): string {
  const detail = parseAppleErrorDetail(errorReply);

  if (detail == null) {
    return `App Store Connect ${method} ${path} failed (${String(status)}).`;
  }

  return `App Store Connect ${method} ${path} failed (${String(status)}): ${detail}`;
}

function parseAppleErrorDetail(errorReply: string): string | null {
  let errorDocument: unknown;

  try {
    errorDocument = parseDocument(errorReply, 'App Store Connect error');
  } catch {
    // A server in front of Apple can answer with a web page, which holds no detail to show.
    return null;
  }

  const appleErrors = pickFields(errorDocument)?.['errors'];

  if (!Array.isArray(appleErrors)) {
    return null;
  }

  // One detail is enough for the error message.
  const firstErrorFields = pickFields(appleErrors[0]);

  if (firstErrorFields == null) {
    return null;
  }

  return pickString(firstErrorFields, 'detail');
}

function pickRetryDelay(headers: Headers, attempt: number): number {
  const retryAfterSeconds = Number(headers.get('retry-after'));
  const hasRetryAfter = Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0;

  if (hasRetryAfter) {
    return Math.min(retryAfterSeconds * 1000, RETRY_WAIT_LIMIT_MILLISECONDS);
  }

  return RETRY_WAIT_STEP_MILLISECONDS * (attempt + 1);
}
