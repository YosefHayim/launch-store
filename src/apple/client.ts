// A deliberately small App Store Connect client: signed fetch, JSON helpers, and retry.

import { createSign } from 'node:crypto';

import type { AppReleaseType } from '../launch-settings.ts';
import { readJson, readObject, readText } from '../unknown-fields.ts';

export interface AppleCredentials {
  keyId: string;
  issuerId: string;
  privateKey: string;
}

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

export interface AppleLiveState {
  appId: string | null;
  version: string | null;
  appStoreState: string | null;
  releaseType: string | null;
  buildNumber: string | null;
  buildProcessingState: string | null;
  reviewState: string | null;
  phasedReleaseState: string | null;
}

export interface ApplePhasedRelease {
  id: string;
  state: string | null;
}

export type PhasedReleaseChange = 'PAUSED' | 'ACTIVE';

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

export interface AppleReleaseClient {
  request(
    method: string,
    path: string,
    document?: unknown,
    accept?: string,
  ): Promise<AppleDocument>;

  /** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps */
  findApp(bundleId: string): Promise<AppleResource>;

  /**
   * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-bundleids
   * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-bundleids
   */
  findOrCreateBundleId(identifier: string, name: string): Promise<string>;

  /** @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-certificates */
  createCertificate(csrContent: string): Promise<{ id: string; content: string }>;

  /** @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-profiles */
  createProfile(input: CreateProfileInput): Promise<{ id: string; content: string }>;

  /** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-appstoreversions */
  findEditableVersion(appId: string, versionString: string): Promise<AppleResource | null>;

  /**
   * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-appstoreversions
   * @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-appstoreversions-_id_
   */
  ensureVersion(
    appId: string,
    versionString: string,
    buildId?: string,
    releaseType?: AppReleaseType,
  ): Promise<string>;

  /** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-builds */
  findBuild(appId: string, version: string, buildNumber: number): Promise<AppleResource | null>;

  /** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-appstoreversions-_id_-appstoreversionphasedrelease */
  readPhasedRelease(versionId: string): Promise<ApplePhasedRelease | null>;

  /** @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-appstoreversionphasedreleases */
  startPhasedRelease(versionId: string): Promise<ApplePhasedRelease>;

  /** @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-appstoreversionphasedreleases-_id_ */
  setPhasedReleaseState(releaseId: string, state: PhasedReleaseChange): Promise<ApplePhasedRelease>;

  /**
   * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-appstoreversions
   * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-appstoreversions-_id_-build
   * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-reviewsubmissions
   * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-appstoreversions-_id_-appstoreversionphasedrelease
   */
  readStoreState(appId: string, version: string): Promise<AppleLiveState>;

  /**
   * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-reviewsubmissions
   * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-reviewsubmissionitems
   * @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-reviewsubmissions-_id_
   */
  submitForReview(appId: string, versionId: string): Promise<string>;
}

interface StoredToken {
  value: string;
  expiresAtMilliseconds: number;
}

export class AppleClient implements AppleReleaseClient {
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

    if (document != null) {
      headers['Content-Type'] = APPLE_JSON;
      init.body = JSON.stringify(document);
    }

    return this.send(0, method, path, init);
  }

  /** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps */
  async findApp(bundleId: string): Promise<AppleResource> {
    const path = `/apps?filter[bundleId]=${encodeURIComponent(bundleId)}&limit=1&fields[apps]=name,bundleId`;
    const document = await this.request('GET', path);
    // The query asks for one app, so the first resource is the bundle ID match.
    const app = readResourceList(document)[0];

    if (app == null) {
      throw new Error(
        `No App Store Connect app for ${bundleId}. Create the app once in App Store Connect.`,
      );
    }

    return app;
  }

  /**
   * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-bundleids
   * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-bundleids
   */
  async findOrCreateBundleId(identifier: string, name: string): Promise<string> {
    const path = `/bundleIds?filter[identifier]=${encodeURIComponent(identifier)}&limit=1`;
    // The query asks for one bundle ID, so the first resource is the existing match.
    const existing = readResourceList(await this.request('GET', path))[0];

    if (existing != null) {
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

  /** @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-certificates */
  async createCertificate(csrContent: string): Promise<{ id: string; content: string }> {
    const created = await this.request('POST', '/certificates', {
      data: {
        type: 'certificates',
        attributes: { certificateType: 'IOS_DISTRIBUTION', csrContent },
      },
    });
    const certificate = readCreatedResource(created);
    const content = readAttribute(certificate, 'certificateContent');

    if (content == null) {
      throw new Error('App Store Connect created a certificate without certificateContent.');
    }

    return { id: certificate.id, content };
  }

  /** @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-profiles */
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

    if (content == null) {
      throw new Error('App Store Connect created a profile without profileContent.');
    }

    return { id: profile.id, content };
  }

  /** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-appstoreversions */
  async findEditableVersion(appId: string, versionString: string): Promise<AppleResource | null> {
    // The app-scoped route is the documented way to list versions for one app.
    const path = `/apps/${appId}/appStoreVersions?limit=50&fields[appStoreVersions]=versionString,appStoreState`;
    const versions = readResourceList(await this.request('GET', path));
    const matchingVersion = versions.find(function versionMatches(resource) {
      return readAttribute(resource, 'versionString') == versionString;
    });

    if (matchingVersion != null) {
      return matchingVersion;
    }

    return (
      versions.find(function versionIsEditable(resource) {
        return readAttribute(resource, 'appStoreState') == 'PREPARE_FOR_SUBMISSION';
      }) ?? null
    );
  }

  /**
   * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-appstoreversions
   * @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-appstoreversions-_id_
   */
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

  /** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-builds */
  async findBuild(
    appId: string,
    version: string,
    buildNumber: number,
  ): Promise<AppleResource | null> {
    const path = `/builds?filter[app]=${appId}&filter[version]=${encodeURIComponent(version)}&filter[processingState]=VALID&limit=50&sort=-createdDate&fields[builds]=version,processingState`;
    const builds = readResourceList(await this.request('GET', path));

    // Prefer the exact build number; ASC sorts newest first, so index 0 is the newest fallback.
    return (
      builds.find(function buildNumberMatches(resource) {
        return readAttribute(resource, 'version') == String(buildNumber);
      }) ??
      builds[0] ??
      null
    );
  }

  /**
   * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-appstoreversions
   * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-appstoreversions-_id_-build
   * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-reviewsubmissions
   * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-appstoreversions-_id_-appstoreversionphasedrelease
   */
  async readStoreState(appId: string, version: string): Promise<AppleLiveState> {
    const versions = readResourceList(
      await this.request(
        'GET',
        `/apps/${appId}/appStoreVersions?limit=50&fields[appStoreVersions]=versionString,appStoreState,releaseType`,
      ),
    );
    const current =
      versions.find(function versionMatches(resource) {
        return readAttribute(resource, 'versionString') == version;
      }) ?? versions[0];

    if (current == null) {
      return emptyAppleLiveState(appId);
    }

    const build = readSingleResource(
      await this.request(
        'GET',
        `/appStoreVersions/${current.id}/build?fields[builds]=version,processingState`,
      ),
    );
    const reviews = readResourceList(
      await this.request(
        'GET',
        `/apps/${appId}/reviewSubmissions?limit=1&sort=-createdDate&fields[reviewSubmissions]=state`,
      ),
    );
    const phased = await this.readPhasedRelease(current.id);

    return {
      appId,
      version: readAttribute(current, 'versionString'),
      appStoreState: readAttribute(current, 'appStoreState'),
      releaseType: readAttribute(current, 'releaseType'),
      buildNumber: build == null ? null : readAttribute(build, 'version'),
      buildProcessingState: build == null ? null : readAttribute(build, 'processingState'),
      reviewState: reviews[0] == null ? null : readAttribute(reviews[0], 'state'),
      phasedReleaseState: phased == null ? null : phased.state,
    };
  }

  /**
   * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-reviewsubmissions
   * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-reviewsubmissionitems
   * @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-reviewsubmissions-_id_
   */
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

  /** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-appstoreversions-_id_-appstoreversionphasedrelease */
  async readPhasedRelease(versionId: string): Promise<ApplePhasedRelease | null> {
    try {
      const phased = readSingleResource(
        await this.request(
          'GET',
          `/appStoreVersions/${versionId}/appStoreVersionPhasedRelease?fields[appStoreVersionPhasedReleases]=phasedReleaseState`,
        ),
      );

      return phased == null ? null : readPhasedReleaseResource(phased);
    } catch (error) {
      if (isMissingResource(error)) {
        return null;
      }

      throw error;
    }
  }

  /** @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-appstoreversionphasedreleases */
  async startPhasedRelease(versionId: string): Promise<ApplePhasedRelease> {
    const created = await this.request('POST', '/appStoreVersionPhasedReleases', {
      data: {
        type: 'appStoreVersionPhasedReleases',
        attributes: { phasedReleaseState: 'INACTIVE' },
        relationships: {
          appStoreVersion: { data: { type: 'appStoreVersions', id: versionId } },
        },
      },
    });

    return readPhasedReleaseResource(readCreatedResource(created));
  }

  /** @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-appstoreversionphasedreleases-_id_ */
  async setPhasedReleaseState(
    releaseId: string,
    state: PhasedReleaseChange,
  ): Promise<ApplePhasedRelease> {
    const updated = readSingleResource(
      await this.request('PATCH', `/appStoreVersionPhasedReleases/${releaseId}`, {
        data: {
          id: releaseId,
          type: 'appStoreVersionPhasedReleases',
          attributes: { phasedReleaseState: state },
        },
      }),
    );

    if (updated == null) {
      throw new Error('App Store Connect returned no phased release.');
    }

    return readPhasedReleaseResource(updated);
  }

  private async readToken(): Promise<string> {
    const cached = this.tokenCache;

    if (cached != null && cached.expiresAtMilliseconds > Date.now()) {
      return cached.value;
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

      if (attempt < this.maxRetries && (status == 429 || status >= 500)) {
        await this.sleep(retryDelay(apiResult.headers, attempt));

        return this.send(attempt + 1, method, pathOrUrl, init);
      }

      throw new Error(appleFailure(method, pathOrUrl, status, detail));
    }

    if (apiResult.status == 204) {
      return {};
    }

    return parseAppleDocument(await apiResult.text());
  }
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/generating-tokens-for-api-requests */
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

export function readResourceList(document: AppleDocument): AppleResource[] {
  const listed = document.data;

  if (!Array.isArray(listed)) {
    return [];
  }

  return listed.map(readResourceEntry);
}

export function readCreatedResource(document: AppleDocument): AppleResource {
  // Create responses put the new resource first in the JSON:API data array.
  const created = readResourceList(document)[0];

  if (created == null) {
    throw new Error('App Store Connect returned no resource.');
  }

  return created;
}

function readSingleResource(document: AppleDocument): AppleResource | null {
  const resourceData = document.data;

  if (resourceData == null || typeof resourceData != 'object' || Array.isArray(resourceData)) {
    return null;
  }

  return readResourceEntry(resourceData);
}

function readPhasedReleaseResource(resource: AppleResource): ApplePhasedRelease {
  return { id: resource.id, state: readAttribute(resource, 'phasedReleaseState') };
}

function emptyAppleLiveState(appId: string): AppleLiveState {
  return {
    appId,
    version: null,
    appStoreState: null,
    releaseType: null,
    buildNumber: null,
    buildProcessingState: null,
    reviewState: null,
    phasedReleaseState: null,
  };
}

function isMissingResource(error: unknown): boolean {
  return error instanceof Error && error.message.includes('(404)');
}

export function readAttribute(resource: AppleResource, name: string): string | null {
  const value = resource.attributes[name];

  if (typeof value != 'string' || value.length == 0) {
    return null;
  }

  return value;
}

function readResourceEntry(entry: unknown): AppleResource {
  const fields = readObject(entry, 'App Store Connect resource');
  const id = fields['id'];

  if (typeof id != 'string' || id.length == 0) {
    throw new Error('App Store Connect returned a resource with no id.');
  }

  const attributeValue = fields['attributes'];
  let attributes: Record<string, unknown> = {};

  if (
    attributeValue != null &&
    typeof attributeValue == 'object' &&
    !Array.isArray(attributeValue)
  ) {
    attributes = readObject(attributeValue, 'App Store Connect attributes');
  }

  return { id, attributes };
}

function parseAppleDocument(documentText: string): AppleDocument {
  const value = readJson(documentText, 'App Store Connect document');

  if (value == null || typeof value != 'object' || Array.isArray(value)) {
    throw new Error('App Store Connect returned invalid JSON.');
  }

  const fields = readObject(value, 'App Store Connect document');

  return {
    data: fields['data'],
    included: fields['included'],
    errors: fields['errors'],
  };
}

function appleFailure(method: string, path: string, status: number, errorText: string): string {
  const detail = readAppleErrorDetail(errorText);

  if (detail == null) {
    return `App Store Connect ${method} ${path} failed (${String(status)}).`;
  }

  return `App Store Connect ${method} ${path} failed (${String(status)}): ${detail}`;
}

function readAppleErrorDetail(errorText: string): string | null {
  const value = readJson(errorText, 'App Store Connect error');

  if (value == null || typeof value != 'object' || Array.isArray(value)) {
    return null;
  }

  const errors = readObject(value, 'App Store Connect error')['errors'];

  if (!Array.isArray(errors)) {
    return null;
  }

  // One detail is enough for the error message.
  const first = errors[0];

  if (first == null || typeof first != 'object' || Array.isArray(first)) {
    return null;
  }

  return readText(readObject(first, 'App Store Connect error detail'), 'detail');
}

function toAppleReleaseType(releaseType: AppReleaseType): string {
  if (releaseType == 'manual') {
    return 'MANUAL';
  }

  return 'AFTER_APPROVAL';
}

function retryDelay(headers: Headers, attempt: number): number {
  const retryAfter = Number(headers.get('retry-after'));

  if (Number.isFinite(retryAfter) && retryAfter > 0) {
    return Math.min(retryAfter * 1000, 10_000);
  }

  return 1000 * (attempt + 1);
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
