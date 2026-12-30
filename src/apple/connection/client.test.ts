import assert from 'node:assert/strict';
import test, { mock } from 'node:test';

import { findApp } from '#src/apple/apps';
import { findBuild } from '#src/apple/builds/find-build';
import { getStoreStatus } from '#src/apple/versions/store-status';
import { ensureVersion } from '#src/apple/versions/app-versions';
import { submitForReview } from '#src/apple/versions/review-submission';
import {
  createPhasedRelease,
  updatePhasedRelease,
  getPhasedRelease,
} from '#src/apple/versions/phased-release';
import { createAppleReply, createTestAppleCredentials } from '#src/apple/connection/apple-api.fake';
import { parseDocument, requireFields } from '#src/unknown-fields';
import { AppleClient } from '#src/apple/connection/client';
import { signAppleToken } from '#src/apple/connection/token';

const credentials = createTestAppleCredentials();

test('the token for Apple is an ES256 JWT with the Apple audience', function signToken(): void {
  const token = signAppleToken(credentials);
  // A JWT is three base64url parts: header, claims, signature.
  const parts = token.split('.');
  const headerSegment = Buffer.from(parts[0] ?? '', 'base64url').toString('utf8');
  const claimsSegment = Buffer.from(parts[1] ?? '', 'base64url').toString('utf8');
  const header = requireFields(parseDocument(headerSegment, 'JWT header'), 'JWT header');
  const tokenClaims = requireFields(parseDocument(claimsSegment, 'JWT claims'), 'JWT claims');

  assert.equal(parts.length, 3);
  assert.equal(header['alg'], 'ES256');
  assert.equal(header['kid'], 'KEY');
  assert.equal(tokenClaims['iss'], 'ISSUER');
  assert.equal(tokenClaims['aud'], 'appstoreconnect-v1');
  assert.ok(parts[2] != null && parts[2].length > 0);
});

test('request retries a transient App Store Connect failure', async function retryRequest(): Promise<void> {
  const urls: string[] = [];
  let attempt = 0;
  const client = new AppleClient(credentials, {
    async fetchImpl(requestTarget: Parameters<typeof fetch>[0]): Promise<Response> {
      urls.push(String(requestTarget));
      attempt += 1;

      const isFirstAttempt = attempt == 1;

      if (isFirstAttempt) {
        return createAppleReply({ errors: [{ detail: 'try again' }] }, 503);
      }

      return createAppleReply({ data: [{ id: 'app-1', attributes: { name: 'Demo' } }] });
    },
    sleep: async function noSleep(): Promise<void> {},
    maxRetries: 1,
  });
  const app = await findApp(client, 'com.demo.app');

  assert.equal(app.id, 'app-1');
  assert.equal(urls.length, 2);
});

for (const { askedSeconds, waitedMilliseconds } of [
  { askedSeconds: '3', waitedMilliseconds: 3000 },
  { askedSeconds: '60', waitedMilliseconds: 10_000 },
]) {
  test(`a retry waits ${waitedMilliseconds} ms when Apple asks for ${askedSeconds} seconds`, async function waitAsAsked(): Promise<void> {
    const waits: number[] = [];
    let attempt = 0;
    const client = new AppleClient(credentials, {
      async fetchImpl(): Promise<Response> {
        attempt += 1;

        if (attempt == 1) {
          return new Response('{}', { status: 429, headers: { 'retry-after': askedSeconds } });
        }

        return createAppleReply({ data: [] });
      },
      async sleep(milliseconds) {
        waits.push(milliseconds);
      },
    });

    await client.request('GET', '/apps');

    assert.deepEqual(waits, [waitedMilliseconds]);
  });
}

test('request throws a plain error with the store status and detail', async function requestFailure(): Promise<void> {
  const client = new AppleClient(credentials, {
    async fetchImpl(): Promise<Response> {
      return createAppleReply({ errors: [{ detail: 'Forbidden resource' }] }, 403);
    },
  });

  await assert.rejects(
    function readForbidden() {
      return findApp(client, 'com.demo.app');
    },
    {
      message:
        'App Store Connect GET /apps?filter[bundleId]=com.demo.app&limit=1&fields[apps]=name,bundleId failed (403): Forbidden resource',
    },
  );
});

test('a build is found by its app version and exact build number', async function findExactBuild(): Promise<void> {
  const appleFetch = mock.fn<typeof fetch>(async function replyWithBuild() {
    return createAppleReply({
      data: [
        { type: 'builds', id: 'build-7', attributes: { version: '7', processingState: 'VALID' } },
      ],
    });
  });
  const client = new AppleClient(credentials, { fetchImpl: appleFetch, maxRetries: 0 });
  const build = await findBuild({ client, appId: 'app-1', version: '1.2.0', buildNumber: 7 });
  const buildsUrl = new URL(String(appleFetch.mock.calls[0]?.arguments[0]));

  assert.equal(build?.id, 'build-7');
  assert.equal(buildsUrl.searchParams.get('filter[preReleaseVersion.version]'), '1.2.0');
  assert.equal(buildsUrl.searchParams.get('filter[version]'), '7');
  assert.equal(buildsUrl.searchParams.get('filter[processingState]'), 'VALID');
});

test('without a build number, the newest processed build is used', async function findNewestBuild(): Promise<void> {
  const appleFetch = mock.fn<typeof fetch>(async function replyWithBuild() {
    return createAppleReply({
      data: [
        { type: 'builds', id: 'build-9', attributes: { version: '9', processingState: 'VALID' } },
      ],
    });
  });
  const client = new AppleClient(credentials, { fetchImpl: appleFetch, maxRetries: 0 });
  const build = await findBuild({ client, appId: 'app-1', version: '1.2.0', buildNumber: null });
  const buildsUrl = new URL(String(appleFetch.mock.calls[0]?.arguments[0]));

  assert.equal(build?.id, 'build-9');
  assert.equal(buildsUrl.searchParams.get('filter[version]'), null);
  assert.equal(buildsUrl.searchParams.get('sort'), '-uploadedDate');
  assert.equal(buildsUrl.searchParams.get('filter[processingState]'), 'VALID');
});

test('the App Store status shows the live version, build, review, and phased release', async function liveStoreStatus(): Promise<void> {
  const client = new AppleClient(credentials, {
    async fetchImpl(requestTarget: Parameters<typeof fetch>[0]): Promise<Response> {
      const url = String(requestTarget);

      const isVersionList = url.includes('/appStoreVersions?');

      if (isVersionList) {
        return createAppleReply({
          data: [
            {
              id: 'version-1',
              attributes: {
                versionString: '1.2.0',
                appStoreState: 'WAITING_FOR_REVIEW',
                releaseType: 'AFTER_APPROVAL',
              },
            },
          ],
        });
      }

      const isBuildLookup = url.includes('/appStoreVersions/version-1/build?');

      if (isBuildLookup) {
        return createAppleReply({
          data: { id: 'build-7', attributes: { version: '7', processingState: 'VALID' } },
        });
      }

      const isReviewSubmissionList = url.includes('/reviewSubmissions?');

      if (isReviewSubmissionList) {
        return createAppleReply({
          data: [{ id: 'submission-1', attributes: { state: 'InReview' } }],
        });
      }

      return createAppleReply({
        data: {
          id: 'phased-1',
          attributes: { phasedReleaseState: 'INACTIVE' },
        },
      });
    },
  });
  const storeStatus = await getStoreStatus(client, 'app-1', '1.2.0');

  assert.deepEqual(storeStatus, {
    appId: 'app-1',
    version: '1.2.0',
    appStoreState: 'WAITING_FOR_REVIEW',
    releaseType: 'AFTER_APPROVAL',
    buildNumber: '7',
    buildProcessingState: 'VALID',
    reviewState: 'InReview',
    phasedReleaseState: 'INACTIVE',
  });
});

test('a missing App Store version is created with the processed build attached', async function createVersion(): Promise<void> {
  const calls: { method: string; url: string; sentDocument: string | null }[] = [];
  const client = new AppleClient(credentials, {
    async fetchImpl(
      requestTarget: Parameters<typeof fetch>[0],
      init?: RequestInit,
    ): Promise<Response> {
      const url = String(requestTarget);
      const method = init?.method ?? 'GET';
      const sentDocument = pickSentDocument(init);

      calls.push({ method, url, sentDocument });

      const isVersionList = url.includes('/appStoreVersions?');

      if (isVersionList) {
        return createAppleReply({ data: [] });
      }

      const isVersionCreation = method == 'POST' && url.endsWith('/appStoreVersions');

      if (isVersionCreation) {
        return createAppleReply({ data: { id: 'version-1', attributes: {} } });
      }

      return new Response(null, { status: 204 });
    },
  });
  const versionId = await ensureVersion({
    client,
    appId: 'app-1',
    versionString: '1.0.0',
    buildId: 'build-1',
  });

  assert.equal(versionId, 'version-1');
  assert.ok(
    calls.some(function versionAttached(call) {
      return call.method == 'PATCH' && call.url.endsWith('/appStoreVersions/version-1');
    }),
  );
  assert.ok(
    calls.some(function releaseScheduled(call) {
      return call.sentDocument?.includes('"releaseType":"AFTER_APPROVAL"') == true;
    }),
  );
});

test('a new App Store version keeps the manual release type', async function manualRelease(): Promise<void> {
  const calls: { method: string; sentDocument: string | null }[] = [];
  const client = new AppleClient(credentials, {
    async fetchImpl(
      requestTarget: Parameters<typeof fetch>[0],
      init?: RequestInit,
    ): Promise<Response> {
      const url = String(requestTarget);
      const method = init?.method ?? 'GET';
      const sentDocument = pickSentDocument(init);

      calls.push({ method, sentDocument });

      const isVersionList = url.includes('/appStoreVersions?');

      if (isVersionList) {
        return createAppleReply({
          data: [{ id: 'version-9', attributes: { versionString: '1.0.0' } }],
        });
      }

      return new Response(null, { status: 204 });
    },
  });
  const versionId = await ensureVersion({
    client,
    appId: 'app-1',
    versionString: '1.0.0',
    buildId: 'build-1',
    releaseType: 'manual',
  });

  assert.equal(versionId, 'version-9');
  assert.ok(
    calls.some(function releaseKeptManual(call) {
      return (
        call.method == 'PATCH' && call.sentDocument?.includes('"releaseType":"MANUAL"') == true
      );
    }),
  );
});

test('sending a version to App Review creates a submission and submits it', async function submit(): Promise<void> {
  const methods: string[] = [];
  const client = new AppleClient(credentials, {
    async fetchImpl(
      requestTarget: Parameters<typeof fetch>[0],
      init?: RequestInit,
    ): Promise<Response> {
      methods.push(init?.method ?? 'GET');
      const url = String(requestTarget);

      const isReviewSubmissionCreation = url.endsWith('/reviewSubmissions');

      if (isReviewSubmissionCreation) {
        return createAppleReply({ data: { id: 'submission-1', attributes: {} } });
      }

      return new Response(null, { status: 204 });
    },
  });
  const submissionId = await submitForReview(client, 'app-1', 'version-1');

  assert.equal(submissionId, 'submission-1');
  assert.deepEqual(methods, ['POST', 'POST', 'PATCH']);
});

test('phased release endpoints post, patch, and read documented shapes', async function phasedRelease(): Promise<void> {
  const calls: { method: string; sentFields: Record<string, unknown> | null }[] = [];
  const client = new AppleClient(credentials, {
    async fetchImpl(
      _requestTarget: Parameters<typeof fetch>[0],
      init?: RequestInit,
    ): Promise<Response> {
      const method = init?.method ?? 'GET';
      const sentDocument = pickSentDocument(init);
      let sentFields: Record<string, unknown> | null = null;
      const hasSentDocument = sentDocument != null;

      if (hasSentDocument) {
        sentFields = requireFields(parseDocument(sentDocument, 'phased request'), 'phased request');
      }

      calls.push({ method, sentFields });

      const isPhasedReleaseCreation = method == 'POST';

      if (isPhasedReleaseCreation) {
        return createAppleReply({
          data: { id: 'phased-1', attributes: { phasedReleaseState: 'INACTIVE' } },
        });
      }

      return createAppleReply({
        data: { id: 'phased-1', attributes: { phasedReleaseState: 'PAUSED' } },
      });
    },
  });
  const started = await createPhasedRelease(client, 'version-1');
  const paused = await updatePhasedRelease(client, 'phased-1', 'PAUSED');
  const read = await getPhasedRelease(client, 'version-1');
  const posted = requireFields(calls[0]?.sentFields?.['data'], 'posted data');
  const relationships = requireFields(posted['relationships'], 'relationships');
  const relatedVersion = requireFields(
    requireFields(relationships['appStoreVersion'], 'appStoreVersion')['data'],
    'relationship data',
  );
  const patched = requireFields(calls[1]?.sentFields?.['data'], 'patched data');

  assert.deepEqual(started, { id: 'phased-1', state: 'INACTIVE' });
  assert.deepEqual(paused, { id: 'phased-1', state: 'PAUSED' });
  assert.deepEqual(read, { id: 'phased-1', state: 'PAUSED' });
  assert.equal(posted['type'], 'appStoreVersionPhasedReleases');
  assert.equal(relatedVersion['id'], 'version-1');
  assert.equal(relatedVersion['type'], 'appStoreVersions');
  assert.equal(patched['id'], 'phased-1');
  assert.deepEqual(requireFields(patched['attributes'], 'attributes'), {
    phasedReleaseState: 'PAUSED',
  });
});

test('a create is not sent again after a server error, since Apple may have created it', async function createOnce(): Promise<void> {
  const appleFetch = mock.fn<typeof fetch>(async function replyWithServerError() {
    return createAppleReply({ errors: [{ detail: 'try later' }] }, 503);
  });
  const client = new AppleClient(credentials, {
    fetchImpl: appleFetch,
    async sleep() {},
  });

  await assert.rejects(client.request('POST', '/certificates', { data: {} }), {
    message: 'App Store Connect POST /certificates failed (503): try later',
  });
  assert.equal(appleFetch.mock.callCount(), 1);
});

test('a create is sent again when Apple refused it for too many requests', async function retryLimitedCreate(): Promise<void> {
  const appleFetch = mock.fn<typeof fetch>(async function replyOnSecondTry() {
    if (appleFetch.mock.callCount() == 0) {
      return createAppleReply({ errors: [{ detail: 'too many requests' }] }, 429);
    }

    return createAppleReply({ data: { id: 'certificate-1' } }, 201);
  });
  const client = new AppleClient(credentials, {
    fetchImpl: appleFetch,
    async sleep() {},
  });

  await client.request('POST', '/certificates', { data: {} });

  assert.equal(appleFetch.mock.callCount(), 2);
});

test('an error page that is not JSON still shows the method, address and status', async function describeErrorPage(): Promise<void> {
  const client = new AppleClient(credentials, {
    async fetchImpl() {
      return new Response('<html>Bad Gateway</html>', { status: 502 });
    },
    maxRetries: 0,
  });

  await assert.rejects(client.request('GET', '/apps'), {
    message: 'App Store Connect GET /apps failed (502).',
  });
});

test('a refusal whose text mentions (404) does not count as a missing resource', async function keepRealError(): Promise<void> {
  const client = new AppleClient(credentials, {
    async fetchImpl() {
      return createAppleReply({ errors: [{ detail: 'The linked build is gone (404)' }] }, 409);
    },
  });

  await assert.rejects(getPhasedRelease(client, 'version-1'), {
    message:
      'App Store Connect GET /appStoreVersions/version-1/appStoreVersionPhasedRelease?fields[appStoreVersionPhasedReleases]=phasedReleaseState failed (409): The linked build is gone (404)',
  });
});

test('a phased release Apple does not have yet counts as missing', async function readMissingRelease(): Promise<void> {
  const client = new AppleClient(credentials, {
    async fetchImpl() {
      return createAppleReply({ errors: [{ detail: 'Not found' }] }, 404);
    },
  });

  assert.equal(await getPhasedRelease(client, 'version-1'), null);
});

function pickSentDocument(init: RequestInit | undefined): string | null {
  const sentDocument = init?.body;
  const hasSentDocument = sentDocument != null;

  if (!hasSentDocument) {
    return null;
  }

  return String(sentDocument);
}
