// A deliberately small App Store Connect client: signed fetch, JSON helpers, and retry.

import { createSign } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';
import { gunzipSync } from 'node:zlib';

import { loadAppleCredentials } from '#src/keychain';
import type { AppReleaseType } from '#src/settings/launch-settings';
import { pickFields, parseDocument, requireFields, pickString } from '#src/unknown-fields';

export interface AppleCredentials {
  keyId: string;
  issuerId: string;
  privateKey: string;
}

const APPLE_API = 'https://api.appstoreconnect.apple.com/v1';

/** The newer endpoints, such as in-app purchases and Game Center, live under /v2. */
export const APPLE_API_V2 = 'https://api.appstoreconnect.apple.com/v2';
const APPLE_AUDIENCE = 'appstoreconnect-v1';
const APPLE_API_MEDIA_TYPE = 'application/vnd.api+json';
const TOKEN_LIFETIME_SECONDS = 20 * 60;
const RETRY_WAIT_LIMIT_MILLISECONDS = 10_000;
const RETRY_WAIT_STEP_MILLISECONDS = 1000;

export interface AppleDocument {
  data?: unknown;
  included?: unknown;
  errors?: unknown;
  links?: unknown;
}

export interface AppleResource {
  id: string;
  attributes: Record<string, unknown> | null;
}

export interface AppleLiveStatus {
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

export type PhasedReleaseChange = 'PAUSED' | 'ACTIVE' | 'COMPLETE';

export interface AppleClientDependencies {
  fetchImpl?: typeof fetch;
  sleep?: (milliseconds: number) => Promise<void>;
  maxRetries?: number;
}

export interface ProvisioningProfileRequest {
  name: string;
  bundleIdId: string;
  certificateId: string;
}

/** Downloads the gzip sales and finance reports, which are files rather than JSON documents. */
export interface AppleReportsClient {
  getReport(path: string): Promise<string>;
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
  createCertificate(certificateSigningRequest: string): Promise<{ id: string; content: string }>;

  /** @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-profiles */
  createProfile(
    profileRequest: ProvisioningProfileRequest,
  ): Promise<{ id: string; content: string }>;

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
  findBuild(
    appId: string,
    version: string,
    buildNumber: number | null,
  ): Promise<AppleResource | null>;

  /** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-appstoreversions-_id_-appstoreversionphasedrelease */
  getPhasedRelease(versionId: string): Promise<ApplePhasedRelease | null>;

  /** @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-appstoreversionphasedreleases */
  createPhasedRelease(versionId: string): Promise<ApplePhasedRelease>;

  /** @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-appstoreversionphasedreleases-_id_ */
  updatePhasedRelease(
    releaseId: string,
    targetStatus: PhasedReleaseChange,
  ): Promise<ApplePhasedRelease>;

  /**
   * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-appstoreversions
   * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-appstoreversions-_id_-build
   * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-reviewsubmissions
   * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-appstoreversions-_id_-appstoreversionphasedrelease
   */
  getStoreStatus(appId: string, version: string): Promise<AppleLiveStatus>;

  /**
   * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-reviewsubmissions
   * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-reviewsubmissionitems
   * @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-reviewsubmissions-_id_
   */
  submitForReview(appId: string, versionId: string): Promise<string>;
}

interface StoredToken {
  bearerToken: string;
  expiresAtMilliseconds: number;
}

export class AppleClient implements AppleReleaseClient, AppleReportsClient {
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

  async request(
    method: string,
    path: string,
    document?: unknown,
    accept = APPLE_API_MEDIA_TYPE,
  ): Promise<AppleDocument> {
    const token = await this.getBearerToken();
    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
      Accept: `${accept}, application/json`,
    };
    const init: RequestInit = { method, headers };

    const hasDocument = document != null;

    if (hasDocument) {
      headers['Content-Type'] = APPLE_API_MEDIA_TYPE;
      init.body = JSON.stringify(document);
    }

    const appleReply = await this.sendWithRetries(0, method, path, init);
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
    const appleReply = await this.sendWithRetries(0, 'GET', path, init);
    const zippedReport = Buffer.from(await appleReply.arrayBuffer());

    return gunzipSync(zippedReport).toString('utf8');
  }

  /** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps */
  async findApp(bundleId: string): Promise<AppleResource> {
    const path = `/apps?filter[bundleId]=${encodeURIComponent(bundleId)}&limit=1&fields[apps]=name,bundleId`;
    const document = await this.request('GET', path);
    // The query asks for one app, so the first resource is the bundle ID match.
    const app = pickResources(document)[0];
    const hasApp = app != null;

    if (!hasApp) {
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
    const existing = pickResources(await this.request('GET', path))[0];

    const hasExistingBundleId = existing != null;

    if (hasExistingBundleId) {
      return existing.id;
    }

    const created = await this.request('POST', '/bundleIds', {
      data: {
        type: 'bundleIds',
        attributes: { name, identifier, platform: 'IOS' },
      },
    });

    return pickCreatedResource(created).id;
  }

  /** @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-certificates */
  async createCertificate(
    certificateSigningRequest: string,
  ): Promise<{ id: string; content: string }> {
    const created = await this.request('POST', '/certificates', {
      data: {
        type: 'certificates',
        attributes: { certificateType: 'IOS_DISTRIBUTION', csrContent: certificateSigningRequest },
      },
    });
    const certificate = pickCreatedResource(created);
    const encodedCertificate = pickAttribute(certificate, 'certificateContent');
    const hasEncodedCertificate = encodedCertificate != null;

    if (!hasEncodedCertificate) {
      throw new Error('App Store Connect created a certificate without certificateContent.');
    }

    return { id: certificate.id, content: encodedCertificate };
  }

  /** @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-profiles */
  async createProfile(
    profileRequest: ProvisioningProfileRequest,
  ): Promise<{ id: string; content: string }> {
    const created = await this.request('POST', '/profiles', {
      data: {
        type: 'profiles',
        attributes: { name: profileRequest.name, profileType: 'IOS_APP_STORE' },
        relationships: {
          bundleId: { data: { type: 'bundleIds', id: profileRequest.bundleIdId } },
          certificates: {
            data: [{ type: 'certificates', id: profileRequest.certificateId }],
          },
        },
      },
    });
    const profile = pickCreatedResource(created);
    const encodedProfile = pickAttribute(profile, 'profileContent');
    const hasEncodedProfile = encodedProfile != null;

    if (!hasEncodedProfile) {
      throw new Error('App Store Connect created a profile without profileContent.');
    }

    return { id: profile.id, content: encodedProfile };
  }

  /** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-appstoreversions */
  async findEditableVersion(appId: string, versionString: string): Promise<AppleResource | null> {
    // The app-scoped route is the documented way to list versions for one app.
    const path = `/apps/${appId}/appStoreVersions?limit=50&fields[appStoreVersions]=versionString,appStoreState`;
    const versions = pickResources(await this.request('GET', path));
    const matchingVersion = versions.find(function versionMatches(resource) {
      return pickAttribute(resource, 'versionString') == versionString;
    });

    const hasMatchingVersion = matchingVersion != null;

    if (hasMatchingVersion) {
      return matchingVersion;
    }

    return (
      versions.find(function versionIsEditable(resource) {
        return pickAttribute(resource, 'appStoreState') == 'PREPARE_FOR_SUBMISSION';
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
    const appleReleaseType = pickAppleReleaseType(releaseType);
    const hasEditableVersion = existing != null;
    let versionId: string;

    if (hasEditableVersion) {
      versionId = existing.id;
    } else {
      const created = await this.request('POST', '/appStoreVersions', {
        data: {
          type: 'appStoreVersions',
          attributes: { platform: 'IOS', versionString, releaseType: appleReleaseType },
          relationships: { app: { data: { type: 'apps', id: appId } } },
        },
      });

      versionId = pickCreatedResource(created).id;
    }

    const versionRelationships: { build?: { data: { type: 'builds'; id: string } } } = {};
    const hasBuild = buildId != null;

    if (hasBuild) {
      versionRelationships.build = { data: { type: 'builds', id: buildId } };
    }

    await this.request('PATCH', `/appStoreVersions/${versionId}`, {
      data: {
        type: 'appStoreVersions',
        id: versionId,
        attributes: { releaseType: appleReleaseType },
        relationships: versionRelationships,
      },
    });

    return versionId;
  }

  /**
   * The processed build with this app version and this exact build number, or the newest
   * processed build of the version when buildNumber is null. A build's own version attribute
   * is its build number; the app version lives on its preReleaseVersion.
   * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-builds
   */
  async findBuild(
    appId: string,
    version: string,
    buildNumber: number | null,
  ): Promise<AppleResource | null> {
    const versionPath = `/builds?filter[app]=${appId}&filter[preReleaseVersion.version]=${encodeURIComponent(version)}&filter[processingState]=VALID&limit=1&fields[builds]=version,processingState`;
    let path = `${versionPath}&sort=-uploadedDate`;
    const hasBuildNumber = buildNumber != null;

    if (hasBuildNumber) {
      path = `${versionPath}&filter[version]=${String(buildNumber)}`;
    }

    const builds = pickResources(await this.request('GET', path));

    return builds[0] ?? null;
  }

  /**
   * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-appstoreversions
   * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-appstoreversions-_id_-build
   * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-reviewsubmissions
   * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-appstoreversions-_id_-appstoreversionphasedrelease
   */
  async getStoreStatus(appId: string, version: string): Promise<AppleLiveStatus> {
    const versions = pickResources(
      await this.request(
        'GET',
        `/apps/${appId}/appStoreVersions?limit=50&fields[appStoreVersions]=versionString,appStoreState,releaseType`,
      ),
    );
    const current =
      versions.find(function versionMatches(resource) {
        return pickAttribute(resource, 'versionString') == version;
      }) ?? versions[0];

    const hasCurrentVersion = current != null;

    if (!hasCurrentVersion) {
      return createEmptyAppleLiveStatus(appId);
    }

    const build = pickSingleResource(
      await this.request(
        'GET',
        `/appStoreVersions/${current.id}/build?fields[builds]=version,processingState`,
      ),
    );
    const reviews = pickResources(
      await this.request(
        'GET',
        `/apps/${appId}/reviewSubmissions?limit=1&sort=-createdDate&fields[reviewSubmissions]=state`,
      ),
    );
    const phased = await this.getPhasedRelease(current.id);

    return {
      appId,
      version: pickAttribute(current, 'versionString'),
      appStoreState: pickAttribute(current, 'appStoreState'),
      releaseType: pickAttribute(current, 'releaseType'),
      buildNumber: pickAttribute(build, 'version'),
      buildProcessingState: pickAttribute(build, 'processingState'),
      reviewState: pickAttribute(reviews[0], 'state'),
      phasedReleaseState: phased?.state ?? null,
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
    const submission = pickCreatedResource(created);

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
  async getPhasedRelease(versionId: string): Promise<ApplePhasedRelease | null> {
    try {
      const phased = pickSingleResource(
        await this.request(
          'GET',
          `/appStoreVersions/${versionId}/appStoreVersionPhasedRelease?fields[appStoreVersionPhasedReleases]=phasedReleaseState`,
        ),
      );

      const hasNoPhasedRelease = phased == null;

      if (hasNoPhasedRelease) {
        return null;
      }

      return parsePhasedRelease(phased);
    } catch (error) {
      if (isMissingResource(error)) {
        return null;
      }

      throw error;
    }
  }

  /** @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-appstoreversionphasedreleases */
  async createPhasedRelease(versionId: string): Promise<ApplePhasedRelease> {
    const created = await this.request('POST', '/appStoreVersionPhasedReleases', {
      data: {
        type: 'appStoreVersionPhasedReleases',
        attributes: { phasedReleaseState: 'INACTIVE' },
        relationships: {
          appStoreVersion: { data: { type: 'appStoreVersions', id: versionId } },
        },
      },
    });

    return parsePhasedRelease(pickCreatedResource(created));
  }

  /** @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-appstoreversionphasedreleases-_id_ */
  async updatePhasedRelease(
    releaseId: string,
    targetStatus: PhasedReleaseChange,
  ): Promise<ApplePhasedRelease> {
    const updated = pickSingleResource(
      await this.request('PATCH', `/appStoreVersionPhasedReleases/${releaseId}`, {
        data: {
          id: releaseId,
          type: 'appStoreVersionPhasedReleases',
          attributes: { phasedReleaseState: targetStatus },
        },
      }),
    );

    const hasUpdatedPhasedRelease = updated != null;

    if (!hasUpdatedPhasedRelease) {
      throw new Error('App Store Connect returned no phased release.');
    }

    return parsePhasedRelease(updated);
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

  private async sendWithRetries(
    attempt: number,
    method: string,
    pathOrUrl: string,
    init: RequestInit,
  ): Promise<Response> {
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

    const isSuccessfulStatus = appleReply.ok;

    if (!isSuccessfulStatus) {
      const detail = await appleReply.text();
      const status = appleReply.status;

      const isRetryableStatus = status == 429 || status >= 500;
      const canRetry = attempt < this.maxRetries && isRetryableStatus;

      if (canRetry) {
        await this.sleep(pickRetryDelay(appleReply.headers, attempt));

        return this.sendWithRetries(attempt + 1, method, pathOrUrl, init);
      }

      throw new Error(describeAppleFailure(method, pathOrUrl, status, detail));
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

/** @see https://developer.apple.com/documentation/appstoreconnectapi/generating-tokens-for-api-requests */
export function signAppleToken(credentials: AppleCredentials): string {
  const header = encodeBase64Url(
    JSON.stringify({ alg: 'ES256', kid: credentials.keyId, typ: 'JWT' }),
  );
  const issuedAtSeconds = Math.floor(Date.now() / 1000);
  const claimsSegment = encodeBase64Url(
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

  return `${prefix}.${encodeBase64Url(signature)}`;
}

export function pickResources(document: AppleDocument): AppleResource[] {
  const listed = document.data;
  const isResourceList = Array.isArray(listed);

  if (!isResourceList) {
    return [];
  }

  return listed.map(parseResource);
}

/** @see https://jsonapi.org/format/#crud-creating-responses-201 */
export function pickCreatedResource(document: AppleDocument): AppleResource {
  // A create response holds the new resource as the single JSON:API data object.
  const created = pickSingleResource(document);
  const hasCreatedResource = created != null;

  if (!hasCreatedResource) {
    throw new Error('App Store Connect returned no resource.');
  }

  return created;
}

export function pickSingleResource(document: AppleDocument): AppleResource | null {
  const resourceFields = pickFields(document.data);
  const hasNoResource = resourceFields == null;

  if (hasNoResource) {
    return null;
  }

  return parseResource(resourceFields);
}

function parsePhasedRelease(resource: AppleResource): ApplePhasedRelease {
  return { id: resource.id, state: pickAttribute(resource, 'phasedReleaseState') };
}

function createEmptyAppleLiveStatus(appId: string): AppleLiveStatus {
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

/** Relationship ids appear only for relationships named in the include parameter. */
export function pickRelationshipId(
  resourceFields: Record<string, unknown>,
  relationshipName: string,
): string | null {
  const relationships = pickFields(resourceFields['relationships']);
  const relationship = pickFields(relationships?.[relationshipName]);
  const linkedResource = pickFields(relationship?.['data']);
  const hasNoLinkedResource = linkedResource == null;

  if (hasNoLinkedResource) {
    return null;
  }

  return pickString(linkedResource, 'id');
}

export function findIncludedResource(
  document: AppleDocument,
  resourceType: string,
  resourceId: string | null,
): Record<string, unknown> | null {
  const includedList: unknown = document.included;
  const hasIncludedList = Array.isArray(includedList);

  if (!hasIncludedList) {
    return null;
  }

  const includedResource: unknown = includedList.find(function isWantedResource(
    candidate: unknown,
  ) {
    const resourceFields = pickFields(candidate);

    return resourceFields?.['type'] == resourceType && resourceFields['id'] == resourceId;
  });

  return pickFields(includedResource);
}

/** The resources of a list document with their relationships, which AppleResource leaves out. */
export function listDocumentResources(document: AppleDocument): Record<string, unknown>[] {
  const listed: unknown = document.data;
  const isResourceList = Array.isArray(listed);

  if (!isResourceList) {
    return [];
  }

  const resourceFieldsList: Record<string, unknown>[] = [];

  for (const candidate of listed) {
    const resourceFields = pickFields(candidate);
    const hasResourceFields = resourceFields != null;

    if (hasResourceFields) {
      resourceFieldsList.push(resourceFields);
    }
  }

  return resourceFieldsList;
}

/** A string attribute, such as startDate, of a resource from listDocumentResources, or null when it has none. */
export function pickListedAttribute(
  resourceFields: Record<string, unknown>,
  name: string,
): string | null {
  const attributes = pickFields(resourceFields['attributes']);
  const hasNoAttributes = attributes == null;

  if (hasNoAttributes) {
    return null;
  }

  return pickString(attributes, name);
}

/** The customer price of the price point a listed resource links to, read from the included list. */
export function findIncludedCustomerPrice(
  document: AppleDocument,
  resourceFields: Record<string, unknown>,
  relationshipName: string,
  pricePointType: string,
): string | null {
  const pricePointId = pickRelationshipId(resourceFields, relationshipName);
  const pricePoint = findIncludedResource(document, pricePointType, pricePointId);
  const pricePointAttributes = pickFields(pricePoint?.['attributes']);
  const hasNoPricePointAttributes = pricePointAttributes == null;

  if (hasNoPricePointAttributes) {
    return null;
  }

  return pickString(pricePointAttributes, 'customerPrice');
}

/**
 * The full URL of the next page of a list, or null on the last page.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/pagedocumentlinks
 */
export function pickNextPageUrl(document: AppleDocument): string | null {
  const pageLinks = pickFields(document.links);
  const hasNoPageLinks = pageLinks == null;

  if (hasNoPageLinks) {
    return null;
  }

  return pickString(pageLinks, 'next');
}

/** Every resource of a list, following the next link until the last page. */
export async function listAllAppleResources(
  client: Pick<AppleReleaseClient, 'request'>,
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

export function pickAttribute(
  resource: AppleResource | null | undefined,
  name: string,
): string | null {
  const attributes = resource?.attributes;
  const hasNoAttributes = attributes == null;

  if (hasNoAttributes) {
    return null;
  }

  return pickString(attributes, name);
}

function parseResource(candidate: unknown): AppleResource {
  const fields = requireFields(candidate, 'App Store Connect resource');
  const id = fields['id'];

  const hasId = typeof id == 'string' && id.length > 0;

  if (!hasId) {
    throw new Error('App Store Connect returned a resource with no id.');
  }

  // JSON:API leaves attributes out when a resource has none.
  const attributes = pickFields(fields['attributes']);

  return { id, attributes };
}

function parseAppleDocument(serializedDocument: string): AppleDocument {
  const documentFields = pickFields(
    parseDocument(serializedDocument, 'App Store Connect document'),
  );
  const hasNoDocumentFields = documentFields == null;

  if (hasNoDocumentFields) {
    throw new Error('App Store Connect returned invalid JSON.');
  }

  return {
    data: documentFields['data'],
    included: documentFields['included'],
    errors: documentFields['errors'],
    links: documentFields['links'],
  };
}

function describeAppleFailure(
  method: string,
  path: string,
  status: number,
  errorReply: string,
): string {
  const detail = parseAppleErrorDetail(errorReply);
  const hasDetail = detail != null;

  if (!hasDetail) {
    return `App Store Connect ${method} ${path} failed (${String(status)}).`;
  }

  return `App Store Connect ${method} ${path} failed (${String(status)}): ${detail}`;
}

function parseAppleErrorDetail(errorReply: string): string | null {
  const errorFields = pickFields(parseDocument(errorReply, 'App Store Connect error'));
  const appleErrors = errorFields?.['errors'];
  const hasAppleErrors = Array.isArray(appleErrors);

  if (!hasAppleErrors) {
    return null;
  }

  // One detail is enough for the error message.
  const firstErrorFields = pickFields(appleErrors[0]);
  const hasNoFirstError = firstErrorFields == null;

  if (hasNoFirstError) {
    return null;
  }

  return pickString(firstErrorFields, 'detail');
}

function pickAppleReleaseType(releaseType: AppReleaseType): string {
  switch (releaseType) {
    case 'manual':
      return 'MANUAL';
    case 'afterApproval':
      return 'AFTER_APPROVAL';
  }
}

function pickRetryDelay(headers: Headers, attempt: number): number {
  const retryAfterSeconds = Number(headers.get('retry-after'));
  const hasRetryAfter = Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0;

  if (hasRetryAfter) {
    return Math.min(retryAfterSeconds * 1000, RETRY_WAIT_LIMIT_MILLISECONDS);
  }

  return RETRY_WAIT_STEP_MILLISECONDS * (attempt + 1);
}

function encodeBase64Url(contents: string | Buffer): string {
  const isString = typeof contents == 'string';

  if (isString) {
    return Buffer.from(contents).toString('base64url');
  }

  return contents.toString('base64url');
}
