// Test helpers for driving the real AppleClient against canned App Store Connect replies.

import { generateKeyPairSync } from 'node:crypto';

import type { AppleCredentials } from '#src/apple/client';

/** Credentials with a fresh P-256 key, so the real client can sign its token. */
export function createTestAppleCredentials(): AppleCredentials {
  const pair = generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });

  return { keyId: 'KEY', issuerId: 'ISSUER', privateKey: pair.privateKey };
}

/** A reply shaped like App Store Connect's: a JSON:API document with a status. */
export function createAppleReply(document: unknown, status = 200): Response {
  return new Response(JSON.stringify(document), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}
