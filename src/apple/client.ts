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
  pickNextPageUrl,
} from '#src/apple/documents';
import { type AppleCredentials, signAppleToken, TOKEN_LIFETIME_SECONDS } from '#src/apple/token';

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

      const isRetryableStatus = status == 429 || status >= 500;
      const canRetry = attempt < this.maxRetries && isRetryableStatus;

      if (canRetry) {
        await this.sleep(pickRetryDelay(appleReply.headers, attempt));

        return this.sendWithRetries({ attempt: attempt + 1, method, pathOrUrl, init });
      }

      throw new Error(
        describeAppleFailure({ method, path: pathOrUrl, status, errorReply: detail }),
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
  const listedResources: AppleResource[] = [];
  let pageUrl: string | null = firstPageUrl;

  while (pageUrl != null) {
    // biome-ignore lint/performance/noAwaitInLoops: each page needs the next link from the one before.
    const pageDocument = await client.request('GET', pageUrl);

    listedResources.push(...pickResources(pageDocument));
    pageUrl = pickNextPageUrl(pageDocument);
  }

  return listedResources;
}

export function isMissingResource(error: unknown): boolean {
  return error instanceof Error && error.message.includes('(404)');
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
  const errorFields = pickFields(parseDocument(errorReply, 'App Store Connect error'));
  const appleErrors = errorFields?.['errors'];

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
