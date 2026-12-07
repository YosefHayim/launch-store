import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import test from 'node:test';

import type { AppleCredentials } from './client.ts';
import { readJson, readObject } from '../unknown-fields.ts';
import { AppleClient, signAppleToken } from './client.ts';

const credentials = createCredentials();

test('signAppleToken creates an ES256 JWT with the Apple audience', function signToken(): void {
  const token = signAppleToken(credentials);
  // A JWT is three base64url parts: header, claims, signature.
  const parts = token.split('.');
  const headerText = Buffer.from(parts[0] ?? '', 'base64url').toString('utf8');
  const claimsText = Buffer.from(parts[1] ?? '', 'base64url').toString('utf8');
  const header = readObject(readJson(headerText, 'JWT header'), 'JWT header');
  const tokenClaims = readObject(readJson(claimsText, 'JWT claims'), 'JWT claims');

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
    async fetchImpl(input: Parameters<typeof fetch>[0]): Promise<Response> {
      urls.push(String(input));
      attempt += 1;

      const isFirstAttempt = attempt == 1;

      if (isFirstAttempt) {
        return jsonDocument({ errors: [{ detail: 'try again' }] }, 503);
      }

      return jsonDocument({ data: [{ id: 'app-1', attributes: { name: 'Demo' } }] });
    },
    sleep: async function noSleep(): Promise<void> {},
    maxRetries: 1,
  });
  const app = await client.findApp('com.demo.app');

  assert.equal(app.id, 'app-1');
  assert.equal(urls.length, 2);
});

test('request throws a plain error with the store status and detail', async function requestFailure(): Promise<void> {
  const client = new AppleClient(credentials, {
    async fetchImpl(): Promise<Response> {
      return jsonDocument({ errors: [{ detail: 'Forbidden resource' }] }, 403);
    },
  });

  await assert.rejects(function readForbidden() {
    return client.findApp('com.demo.app');
  }, /App Store Connect GET \/apps.*\(403\): Forbidden resource/);
});

test('readStoreState returns live version, build, review, and phased-release state', async function liveState(): Promise<void> {
  const client = new AppleClient(credentials, {
    async fetchImpl(input: Parameters<typeof fetch>[0]): Promise<Response> {
      const url = String(input);

      const isVersionList = url.includes('/appStoreVersions?');

      if (isVersionList) {
        return jsonDocument({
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
        return jsonDocument({
          data: { id: 'build-7', attributes: { version: '7', processingState: 'VALID' } },
        });
      }

      const isReviewSubmissionList = url.includes('/reviewSubmissions?');

      if (isReviewSubmissionList) {
        return jsonDocument({
          data: [{ id: 'submission-1', attributes: { state: 'InReview' } }],
        });
      }

      return jsonDocument({
        data: {
          id: 'phased-1',
          attributes: { phasedReleaseState: 'INACTIVE' },
        },
      });
    },
  });
  const state = await client.readStoreState('app-1', '1.2.0');

  assert.deepEqual(state, {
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

test('ensureVersion creates a version and attaches the processed build', async function ensureVersion(): Promise<void> {
  const calls: { method: string; url: string; sentDocument: string | null }[] = [];
  const client = new AppleClient(credentials, {
    async fetchImpl(input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const sentDocument = pickSentDocument(init);

      calls.push({ method, url, sentDocument });

      const isVersionList = url.includes('/appStoreVersions?');

      if (isVersionList) {
        return jsonDocument({ data: [] });
      }

      const isVersionCreation = method == 'POST' && url.endsWith('/appStoreVersions');

      if (isVersionCreation) {
        return jsonDocument({ data: [{ id: 'version-1', attributes: {} }] });
      }

      return new Response(null, { status: 204 });
    },
  });
  const versionId = await client.ensureVersion('app-1', '1.0.0', 'build-1');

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

test('ensureVersion honors a manual release type', async function manualRelease(): Promise<void> {
  const calls: { method: string; sentDocument: string | null }[] = [];
  const client = new AppleClient(credentials, {
    async fetchImpl(input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const sentDocument = pickSentDocument(init);

      calls.push({ method, sentDocument });

      const isVersionList = url.includes('/appStoreVersions?');

      if (isVersionList) {
        return jsonDocument({
          data: [{ id: 'version-9', attributes: { versionString: '1.0.0' } }],
        });
      }

      return new Response(null, { status: 204 });
    },
  });
  const versionId = await client.ensureVersion('app-1', '1.0.0', 'build-1', 'manual');

  assert.equal(versionId, 'version-9');
  assert.ok(
    calls.some(function releaseKeptManual(call) {
      return (
        call.method == 'PATCH' && call.sentDocument?.includes('"releaseType":"MANUAL"') == true
      );
    }),
  );
});

test('submitForReview creates a submission and submits it', async function submit(): Promise<void> {
  const methods: string[] = [];
  const client = new AppleClient(credentials, {
    async fetchImpl(input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> {
      methods.push(init?.method ?? 'GET');
      const url = String(input);

      const isReviewSubmissionCreation = url.endsWith('/reviewSubmissions');

      if (isReviewSubmissionCreation) {
        return jsonDocument({ data: [{ id: 'submission-1', attributes: {} }] });
      }

      return new Response(null, { status: 204 });
    },
  });
  const submissionId = await client.submitForReview('app-1', 'version-1');

  assert.equal(submissionId, 'submission-1');
  assert.deepEqual(methods, ['POST', 'POST', 'PATCH']);
});

test('phased release endpoints post, patch, and read documented shapes', async function phasedRelease(): Promise<void> {
  const calls: { method: string; sentFields: Record<string, unknown> | null }[] = [];
  const client = new AppleClient(credentials, {
    async fetchImpl(_input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> {
      const method = init?.method ?? 'GET';
      const sentDocument = pickSentDocument(init);
      let sentFields: Record<string, unknown> | null = null;
      const hasSentDocument = sentDocument != null;

      if (hasSentDocument) {
        sentFields = readObject(readJson(sentDocument, 'phased request'), 'phased request');
      }

      calls.push({ method, sentFields });

      const isPhasedReleaseCreation = method == 'POST';

      if (isPhasedReleaseCreation) {
        return jsonDocument({
          data: [{ id: 'phased-1', attributes: { phasedReleaseState: 'INACTIVE' } }],
        });
      }

      return jsonDocument({
        data: { id: 'phased-1', attributes: { phasedReleaseState: 'PAUSED' } },
      });
    },
  });
  const started = await client.startPhasedRelease('version-1');
  const paused = await client.setPhasedReleaseState('phased-1', 'PAUSED');
  const read = await client.readPhasedRelease('version-1');
  const posted = readObject(calls[0]?.sentFields?.['data'], 'posted data');
  const relationships = readObject(posted['relationships'], 'relationships');
  const relatedVersion = readObject(
    readObject(relationships['appStoreVersion'], 'appStoreVersion')['data'],
    'relationship data',
  );
  const patched = readObject(calls[1]?.sentFields?.['data'], 'patched data');

  assert.deepEqual(started, { id: 'phased-1', state: 'INACTIVE' });
  assert.deepEqual(paused, { id: 'phased-1', state: 'PAUSED' });
  assert.deepEqual(read, { id: 'phased-1', state: 'PAUSED' });
  assert.equal(posted['type'], 'appStoreVersionPhasedReleases');
  assert.equal(relatedVersion['id'], 'version-1');
  assert.equal(relatedVersion['type'], 'appStoreVersions');
  assert.equal(patched['id'], 'phased-1');
  assert.deepEqual(readObject(patched['attributes'], 'attributes'), {
    phasedReleaseState: 'PAUSED',
  });
});

function createCredentials(): AppleCredentials {
  const pair = generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });

  return { keyId: 'KEY', issuerId: 'ISSUER', privateKey: pair.privateKey };
}

function jsonDocument(document: unknown, status = 200): Response {
  return new Response(JSON.stringify(document), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function pickSentDocument(init: RequestInit | undefined): string | null {
  const sentDocument = init?.body;
  const hasSentDocument = sentDocument != null;

  if (!hasSentDocument) {
    return null;
  }

  return String(sentDocument);
}
