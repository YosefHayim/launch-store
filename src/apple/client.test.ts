import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import test from 'node:test';

import type { AppleCredentials } from '../types.ts';
import { AppleClient, signAppleToken } from './client.ts';

const credentials = createCredentials();

test('signAppleToken creates an ES256 JWT with the Apple audience', function signToken(): void {
  const token = signAppleToken(credentials);
  const parts = token.split('.');

  assert.equal(parts.length, 3);
  const header = JSON.parse(Buffer.from(parts[0] ?? '', 'base64url').toString('utf8')) as Record<
    string,
    unknown
  >;
  const tokenClaims = JSON.parse(
    Buffer.from(parts[1] ?? '', 'base64url').toString('utf8'),
  ) as Record<string, unknown>;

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
    fetchImpl: async function fakeFetch(input) {
      urls.push(String(input));
      attempt += 1;

      if (attempt == 1) {
        return jsonDocument({ errors: [{ detail: 'try again' }] }, 503);
      }

      return jsonDocument({ data: [{ id: 'app-1', attributes: { name: 'Demo' } }] });
    } as typeof fetch,
    sleep: async function noSleep(): Promise<void> {},
    maxRetries: 1,
  });
  const app = await client.findApp('com.demo.app');

  assert.equal(app.id, 'app-1');
  assert.equal(urls.length, 2);
});

test('ensureVersion creates a version and attaches the processed build', async function ensureVersion(): Promise<void> {
  const calls: { method: string; url: string; sentDocument: string }[] = [];
  const client = new AppleClient(credentials, {
    fetchImpl: async function fakeFetch(input, init) {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const sentDocument = init?.body == null ? '' : String(init.body);

      calls.push({ method, url, sentDocument });

      if (url.includes('/appStoreVersions?')) {
        return jsonDocument({ data: [] });
      }

      if (method == 'POST' && url.endsWith('/appStoreVersions')) {
        return jsonDocument({ data: [{ id: 'version-1', attributes: {} }] });
      }

      return new Response(null, { status: 204 });
    } as typeof fetch,
  });
  const versionId = await client.ensureVersion('app-1', '1.0.0', 'build-1');

  assert.equal(versionId, 'version-1');
  assert.ok(
    calls.some(function isAttach(call) {
      return call.method == 'PATCH' && call.url.endsWith('/appStoreVersions/version-1');
    }),
  );
  assert.ok(
    calls.some(function schedulesRelease(call) {
      return call.sentDocument.includes('"releaseType":"AFTER_APPROVAL"');
    }),
  );
});

test('ensureVersion honors a manual release type', async function manualRelease(): Promise<void> {
  const calls: { method: string; sentDocument: string }[] = [];
  const client = new AppleClient(credentials, {
    fetchImpl: async function fakeFetch(input, init) {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const sentDocument = init?.body == null ? '' : String(init.body);

      calls.push({ method, sentDocument });

      if (url.includes('/appStoreVersions?')) {
        return jsonDocument({
          data: [{ id: 'version-9', attributes: { versionString: '1.0.0' } }],
        });
      }

      return new Response(null, { status: 204 });
    } as typeof fetch,
  });
  const versionId = await client.ensureVersion('app-1', '1.0.0', 'build-1', 'manual');

  assert.equal(versionId, 'version-9');
  assert.ok(
    calls.some(function keepsReleaseManual(call) {
      return call.method == 'PATCH' && call.sentDocument.includes('"releaseType":"MANUAL"');
    }),
  );
});

test('submitForReview creates a submission and submits it', async function submit(): Promise<void> {
  const methods: string[] = [];
  const client = new AppleClient(credentials, {
    fetchImpl: async function fakeFetch(input, init) {
      methods.push(init?.method ?? 'GET');
      const url = String(input);

      if (url.endsWith('/reviewSubmissions')) {
        return jsonDocument({ data: [{ id: 'submission-1', attributes: {} }] });
      }

      return new Response(null, { status: 204 });
    } as typeof fetch,
  });
  const submissionId = await client.submitForReview('app-1', 'version-1');

  assert.equal(submissionId, 'submission-1');
  assert.deepEqual(methods, ['POST', 'POST', 'PATCH']);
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
