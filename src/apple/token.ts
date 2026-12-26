import { createSign } from 'node:crypto';

export interface AppleCredentials {
  keyId: string;
  issuerId: string;
  privateKey: string;
}

const APPLE_AUDIENCE = 'appstoreconnect-v1';

export const TOKEN_LIFETIME_SECONDS = 20 * 60;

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

function encodeBase64Url(contents: string | Buffer): string {
  if (typeof contents == 'string') {
    return Buffer.from(contents).toString('base64url');
  }

  return contents.toString('base64url');
}
