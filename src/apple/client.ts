// A deliberately small App Store Connect client: signed fetch, JSON helpers, and retry.

import { createSign } from 'node:crypto';

import type { AppReleaseType, AppleCredentials } from '../types.ts';

const APPLE_API = 'https://api.appstoreconnect.apple.com/v1';
const APPLE_AUDIENCE = 'appstoreconnect-v1';
const APPLE_JSON = 'application/vnd.api+json';
const TOKEN_LIFETIME_SECONDS = 20 * 60;

export interface AppleDocument {
  data?: unknown;
  included?: unknown;
  errors?: unknown;
}

export interface AppleResource {
  id: string;
  attributes: Record<string, unknown>;
}

export interface AppleClientOptions {
  fetchImpl?: typeof fetch;
  sleep?: (milliseconds: number) => Promise<void>;
  maxRetries?: number;
}

export interface CreateProfileInput {
  name: string;
  bundleIdId: string;
  certificateId: string;
}

interface StoredToken {
  value: string;
  expiresAtMilliseconds: number;
}

export class AppleClient {
  private readonly credentials: AppleCredentials;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (milliseconds: number) => Promise<void>;
  private readonly maxRetries: number;
  private tokenCache: StoredToken | null = null;

  constructor(credentials: AppleCredentials, options: AppleClientOptions = {}) {
    this.credentials = credentials;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.sleep = options.sleep ?? sleepMilliseconds;
    this.maxRetries = options.maxRetries ?? 2;
  }

  async request(
    method: string,
    path: string,
    document?: unknown,
    accept = APPLE_JSON,
  ): Promise<AppleDocument> {
    const token = await this.readToken();
    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
      Accept: `${accept}, application/json`,
    };
    const init: RequestInit = { method, headers };
    const hasDocument = document != null;

    if (hasDocument) {
      headers['Content-Type'] = APPLE_JSON;
      init.body = JSON.stringify(document);
    }

    return this.send(0, method, path, init);
  }

  async findApp(bundleId: string): Promise<AppleResource> {
    const path = `/apps?filter[bundleId]=${encodeURIComponent(bundleId)}&limit=1&fields[apps]=name,bundleId`;
    const document = await this.request('GET', path);
    const app = readResourceList(document)[0];
    const isMissing = app == null;

    if (isMissing) {
      throw new Error(
        `No App Store Connect app for ${bundleId}. Create the app once in App Store Connect.`,
      );
    }

    return app;
  }

  async findOrCreateBundleId(identifier: string, name: string): Promise<string> {
    const path = `/bundleIds?filter[identifier]=${encodeURIComponent(identifier)}&limit=1`;
    const existing = readResourceList(await this.request('GET', path))[0];
    const hasExisting = existing != null;

    if (hasExisting) {
      return existing.id;
    }

    const created = await this.request('POST', '/bundleIds', {
      data: {
        type: 'bundleIds',
        attributes: { name, identifier, platform: 'IOS' },
      },
    });

    return readCreatedResource(created).id;
  }

  async createCertificate(csrContent: string): Promise<{ id: string; content: string }> {
    const created = await this.request('POST', '/certificates', {
      data: {
        type: 'certificates',
        attributes: { certificateType: 'IOS_DISTRIBUTION', csrContent },
      },
    });
    const certificate = readCreatedResource(created);
    const content = readAttribute(certificate, 'certificateContent');
    const isMissing = content == null;

    if (isMissing) {
      throw new Error('App Store Connect created a certificate without certificateContent.');
    }

    return { id: certificate.id, content };
  }

  async createProfile(input: CreateProfileInput): Promise<{ id: string; content: string }> {
    const created = await this.request('POST', '/profiles', {
      data: {
        type: 'profiles',
        attributes: { name: input.name, profileType: 'IOS_APP_STORE' },
        relationships: {
          bundleId: { data: { type: 'bundleIds', id: input.bundleIdId } },
          certificates: {
            data: [{ type: 'certificates', id: input.certificateId }],
          },
        },
      },
    });
    const profile = readCreatedResource(created);
    const content = readAttribute(profile, 'profileContent');
    const isMissing = content == null;

    if (isMissing) {
      throw new Error('App Store Connect created a profile without profileContent.');
    }

    return { id: profile.id, content };
  }

  async findEditableVersion(appId: string, versionString: string): Promise<AppleResource | null> {
    const path = `/appStoreVersions?filter[app]=${appId}&limit=50&fields[appStoreVersions]=versionString,appStoreState`;
    const versions = readResourceList(await this.request('GET', path));
    const matching = versions.find(function hasVersion(resource) {
      return readAttribute(resource, 'versionString') == versionString;
    });
    const hasMatch = matching != null;

    if (hasMatch) {
      return matching;
    }

    return (
      versions.find(function isEditable(resource) {
        return readAttribute(resource, 'appStoreState') == 'PREPARE_FOR_SUBMISSION';
      }) ?? null
    );
  }

  async ensureVersion(
    appId: string,
    versionString: string,
    buildId?: string,
    releaseType: AppReleaseType = 'afterApproval',
  ): Promise<string> {
    const existing = await this.findEditableVersion(appId, versionString);
    const appleReleaseType = toAppleReleaseType(releaseType);
    let versionId = existing?.id;

    if (versionId == null) {
      const created = await this.request('POST', '/appStoreVersions', {
        data: {
          type: 'appStoreVersions',
          attributes: { platform: 'IOS', versionString, releaseType: appleReleaseType },
          relationships: { app: { data: { type: 'apps', id: appId } } },
        },
      });

      versionId = readCreatedResource(created).id;
    }

    await this.request('PATCH', `/appStoreVersions/${versionId}`, {
      data: {
        type: 'appStoreVersions',
        id: versionId,
        attributes: { releaseType: appleReleaseType },
        relationships: buildId == null ? {} : { build: { data: { type: 'builds', id: buildId } } },
      },
    });

    return versionId;
  }

  async findBuild(
    appId: string,
    version: string,
    buildNumber: number,
  ): Promise<AppleResource | null> {
    const path = `/builds?filter[app]=${appId}&filter[version]=${encodeURIComponent(version)}&filter[processingState]=VALID&limit=50&sort=-createdDate&fields[builds]=version,processingState`;
    const builds = readResourceList(await this.request('GET', path));

    return (
      builds.find(function hasBuildNumber(resource) {
        return readAttribute(resource, 'version') == String(buildNumber);
      }) ??
      builds[0] ??
      null
    );
  }

  async submitForReview(appId: string, versionId: string): Promise<string> {
    const created = await this.request('POST', '/reviewSubmissions', {
      data: {
        type: 'reviewSubmissions',
        attributes: { platform: 'IOS' },
        relationships: { app: { data: { type: 'apps', id: appId } } },
      },
    });
    const submission = readCreatedResource(created);

    await this.request('POST', '/reviewSubmissionItems', {
      data: {
        type: 'reviewSubmissionItems',
        relationships: {
          reviewSubmission: { data: { type: 'reviewSubmissions', id: submission.id } },
          appStoreVersion: { data: { type: 'appStoreVersions', id: versionId } },
        },
      },
    });

    await this.request('PATCH', `/reviewSubmissions/${submission.id}`, {
      data: {
        type: 'reviewSubmissions',
        id: submission.id,
        attributes: { submitted: true },
      },
    });

    return submission.id;
  }

  private async readToken(): Promise<string> {
    const freshToken = readFreshToken(this.tokenCache);

    if (freshToken != null) {
      return freshToken;
    }

    const token = signAppleToken(this.credentials);

    this.tokenCache = {
      value: token,
      expiresAtMilliseconds: Date.now() + (TOKEN_LIFETIME_SECONDS - 60) * 1000,
    };

    return token;
  }

  private async send(
    attempt: number,
    method: string,
    pathOrUrl: string,
    init: RequestInit,
  ): Promise<AppleDocument> {
    const url = pathOrUrl.startsWith('http') ? pathOrUrl : `${APPLE_API}${pathOrUrl}`;
    let apiResult: Response;

    try {
      apiResult = await this.fetchImpl(url, init);
    } catch (error) {
      throw new Error(`App Store Connect ${method} ${pathOrUrl} failed.`, { cause: error });
    }

    if (!apiResult.ok) {
      const detail = await apiResult.text();
      const status = apiResult.status;
      const canRetry = shouldRetry(status, attempt, this.maxRetries);

      if (canRetry) {
        await this.sleep(retryDelay(apiResult.headers, attempt));

        return this.send(attempt + 1, method, pathOrUrl, init);
      }

      throw new AppleRequestError(appleFailure(method, pathOrUrl, status, detail), status);
    }

    if (apiResult.status == 204) {
      return {};
    }

    return parseAppleDocument(await apiResult.text());
  }
}

export function signAppleToken(credentials: AppleCredentials): string {
  const header = base64Url(JSON.stringify({ alg: 'ES256', kid: credentials.keyId, typ: 'JWT' }));
  const issuedAtSeconds = Math.floor(Date.now() / 1000);
  const claimsSegment = base64Url(
    JSON.stringify({
      iss: credentials.issuerId,
      iat: issuedAtSeconds,
      exp: issuedAtSeconds + TOKEN_LIFETIME_SECONDS,
      aud: APPLE_AUDIENCE,
    }),
  );
  const prefix = `${header}.${claimsSegment}`;
  const signer = createSign('SHA256');

  // The private key signs a JWT; it is not a password hash.
  // codeql[js/insufficient-password-hash]
  signer.update(prefix);
  signer.end();

  const signature = signer.sign({
    key: credentials.privateKey,
    dsaEncoding: 'ieee-p1363',
  });

  return `${prefix}.${base64Url(signature)}`;
}

export class AppleRequestError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'AppleRequestError';
    this.status = status;
  }
}

export function readResourceList(document: AppleDocument): AppleResource[] {
  const listed = document.data;
  const isValid = Array.isArray(listed);

  if (!isValid) {
    return [];
  }

  return listed.map(readResourceEntry);
}

export function readCreatedResource(document: AppleDocument): AppleResource {
  const created = readResourceList(document)[0];
  const isMissing = created == null;

  if (isMissing) {
    throw new Error('App Store Connect returned no resource.');
  }

  return created;
}

export function readAttribute(resource: AppleResource, name: string): string | null {
  const value = resource.attributes[name];

  return typeof value == 'string' && value.length > 0 ? value : null;
}

function readResourceEntry(entry: unknown): AppleResource {
  if (typeof entry != 'object') {
    throw new Error('App Store Connect returned an invalid resource.');
  }

  if (entry == null) {
    throw new Error('App Store Connect returned an invalid resource.');
  }

  const fields = entry as Record<string, unknown>;
  const id = fields['id'];
  const hasId = typeof id == 'string' && id.length > 0;

  if (!hasId) {
    throw new Error('App Store Connect returned a resource with no id.');
  }

  const attributes = fields['attributes'];

  if (typeof attributes != 'object') {
    return { id, attributes: {} };
  }

  if (attributes == null) {
    return { id, attributes: {} };
  }

  return { id, attributes: attributes as Record<string, unknown> };
}

function parseAppleDocument(documentText: string): AppleDocument {
  let parsed: unknown;

  try {
    parsed = JSON.parse(documentText) as unknown;
  } catch (error) {
    throw new Error('App Store Connect returned invalid JSON.', { cause: error });
  }

  if (typeof parsed != 'object') {
    throw new Error('App Store Connect returned invalid JSON.');
  }

  if (parsed == null) {
    throw new Error('App Store Connect returned invalid JSON.');
  }

  return parsed as AppleDocument;
}

function appleFailure(method: string, path: string, status: number, errorText: string): string {
  const detail = readAppleErrorDetail(errorText);

  if (detail == null) {
    return `App Store Connect ${method} ${path} failed (${String(status)}).`;
  }

  return `App Store Connect ${method} ${path} failed (${String(status)}): ${detail}`;
}

function readAppleErrorDetail(errorText: string): string | null {
  let parsed: unknown;

  try {
    parsed = JSON.parse(errorText) as unknown;
  } catch {
    return null;
  }

  if (typeof parsed != 'object') {
    return null;
  }

  if (parsed == null) {
    return null;
  }

  const errors = (parsed as Record<string, unknown>)['errors'];
  const isValid = Array.isArray(errors);

  if (!isValid) {
    return null;
  }

  const first = errors[0];

  if (typeof first != 'object') {
    return null;
  }

  if (first == null) {
    return null;
  }

  const detail = (first as Record<string, unknown>)['detail'];

  return typeof detail == 'string' ? detail : null;
}

function toAppleReleaseType(releaseType: AppReleaseType): string {
  if (releaseType == 'manual') {
    return 'MANUAL';
  }

  return 'AFTER_APPROVAL';
}

function readFreshToken(cached: StoredToken | null): string | null {
  if (cached == null) {
    return null;
  }

  const isFresh = cached.expiresAtMilliseconds > Date.now();

  if (!isFresh) {
    return null;
  }

  return cached.value;
}

function shouldRetry(status: number, attempt: number, maxRetries: number): boolean {
  if (attempt >= maxRetries) {
    return false;
  }

  return isTransientStatus(status);
}

function isTransientStatus(status: number): boolean {
  if (status == 429) {
    return true;
  }

  if (status >= 500) {
    return true;
  }

  return false;
}

function retryDelay(headers: Headers, attempt: number): number {
  const retryAfter = Number(headers.get('retry-after'));

  if (!Number.isFinite(retryAfter)) {
    return 1000 * (attempt + 1);
  }

  if (retryAfter <= 0) {
    return 1000 * (attempt + 1);
  }

  return Math.min(retryAfter * 1000, 10_000);
}

function sleepMilliseconds(milliseconds: number): Promise<void> {
  return new Promise(function settle(resolve) {
    setTimeout(resolve, milliseconds);
  });
}

function base64Url(contents: string | Buffer): string {
  const buffer = typeof contents == 'string' ? Buffer.from(contents) : contents;

  return buffer.toString('base64url');
}
