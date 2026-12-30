// Test helpers: canned App Store Connect replies, for the real AppleClient or in its place.

import { generateKeyPairSync } from 'node:crypto';

import type { AppleRequestClient } from '#src/apple/connection/client';
import type { AppleDocument, AppleResource } from '#src/apple/connection/documents';
import type { AppleCredentials } from '#src/apple/connection/token';

/** Credentials with a fresh P-256 key, so the real client can sign its token. */
export function createTestAppleCredentials(): AppleCredentials {
  const pair = generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });

  return { keyId: 'KEY', issuerId: 'ISSUER', privateKey: pair.privateKey };
}

interface DemoAppStore extends AppleRequestClient {
  versions: AppleResource[];
}

/** A stand-in App Store with one app, app-1. The test answers every other request itself. */
export function createDemoAppStore(demoAppStore: DemoAppStore): AppleRequestClient {
  return {
    async request(method: string, path: string, document?: unknown): Promise<AppleDocument> {
      if (path.startsWith('/apps?filter[bundleId]=')) {
        return { data: [{ type: 'apps', id: 'app-1', attributes: {} }] };
      }

      if (path.startsWith('/apps/app-1/appStoreVersions?')) {
        return { data: demoAppStore.versions };
      }

      return demoAppStore.request(method, path, document);
    },
  };
}

/** A reply shaped like App Store Connect's: a JSON:API document with a status. */
export function createAppleReply(document: unknown, status = 200): Response {
  return new Response(JSON.stringify(document), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}
