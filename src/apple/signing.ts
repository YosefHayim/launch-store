// Creates the distribution certificate and App Store profile through ASC.
// The private key goes into the macOS keychain; no secret is written to the repo.

import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  getKeychainSecret,
  macosKeychainRunner,
  saveKeychainSecret,
  type KeychainRunner,
} from '../keychain.ts';
import type { CommandRunner } from '../command-runner.ts';
import type { ProvisioningProfileRequest } from './client.ts';

export interface SigningAssets {
  bundleIdId: string;
  certificateId: string;
  certificateName: string;
  profileName: string;
  teamId: string;
  identityAccount: string;
}

export interface SigningClient {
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
}

export interface SigningTarget {
  appName: string;
  bundleId: string;
}

export interface SigningDependencies {
  runner: CommandRunner;
  secrets?: KeychainRunner;
  homeDirectory?: string;
}

/**
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-certificates
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-profiles
 */
export async function ensureSigning(
  client: SigningClient,
  signingTarget: SigningTarget,
  dependencies: SigningDependencies,
  existing?: SigningAssets,
): Promise<SigningAssets> {
  const hasExistingSigning = existing != null;

  if (hasExistingSigning) {
    return existing;
  }

  const secrets = dependencies.secrets ?? macosKeychainRunner;
  const identityAccount = `ios:${signingTarget.bundleId}:identity`;
  const certificateName = `${signingTarget.appName} Launch Distribution`;
  const profileName = `${signingTarget.appName} Launch App Store`;

  const bundleIdId = await client.findOrCreateBundleId(
    signingTarget.bundleId,
    signingTarget.appName,
  );
  const workDir = await mkdtemp(join(tmpdir(), 'launch-sign-'));

  try {
    const keyPath = join(workDir, 'key.pem');
    const csrPath = join(workDir, 'request.csr');

    await dependencies.runner.run('openssl', [
      'req',
      '-new',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      keyPath,
      '-out',
      csrPath,
      '-subj',
      `/CN=${certificateName}`,
    ]);

    const csr = await readFile(csrPath, 'utf8');
    const certificate = await client.createCertificate(csr);
    const certificateDerPath = join(workDir, 'certificate.cer');
    const certificatePemPath = join(workDir, 'certificate.pem');

    await writeFile(certificateDerPath, Buffer.from(certificate.content, 'base64'));

    await dependencies.runner.run('openssl', [
      'x509',
      '-inform',
      'DER',
      '-in',
      certificateDerPath,
      '-out',
      certificatePemPath,
    ]);

    const passphrase = randomBytes(16).toString('hex');
    const identityPath = join(workDir, 'identity.p12');

    await dependencies.runner.run('openssl', [
      'pkcs12',
      '-export',
      '-inkey',
      keyPath,
      '-in',
      certificatePemPath,
      '-out',
      identityPath,
      '-passout',
      `pass:${passphrase}`,
    ]);

    const identityP12 = (await readFile(identityPath)).toString('base64');

    await saveKeychainSecret(secrets, identityAccount, identityP12);

    await dependencies.runner.run('security', [
      'import',
      identityPath,
      '-P',
      passphrase,
      '-T',
      '/usr/bin/codesign',
      '-T',
      '/usr/bin/xcodebuild',
    ]);

    const profile = await client.createProfile({
      name: profileName,
      bundleIdId,
      certificateId: certificate.id,
    });
    const profilePath = join(workDir, `${signingTarget.bundleId}.mobileprovision`);

    await writeFile(profilePath, Buffer.from(profile.content, 'base64'));

    const profileDump = await dependencies.runner.run('security', ['cms', '-D', '-i', profilePath]);
    const uuid = parseProfileUuid(profileDump.stdout);
    const teamId = parseProfileTeamId(profileDump.stdout);
    const profilesDirectory = join(
      dependencies.homeDirectory ?? homedir(),
      'Library',
      'MobileDevice',
      'Provisioning Profiles',
    );

    await installProfile(profilePath, uuid, profilesDirectory);

    return {
      bundleIdId,
      certificateId: certificate.id,
      certificateName,
      profileName,
      teamId,
      identityAccount,
    };
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

export async function hasStoredIdentity(
  account: string,
  secrets: KeychainRunner = macosKeychainRunner,
): Promise<boolean> {
  const storedIdentity = await getKeychainSecret(secrets, account);
  const hasIdentity = storedIdentity != null && storedIdentity.length > 0;

  return hasIdentity;
}

async function installProfile(
  profilePath: string,
  uuid: string,
  profilesDirectory: string,
): Promise<void> {
  await mkdir(profilesDirectory, { recursive: true });
  await writeFile(join(profilesDirectory, `${uuid}.mobileprovision`), await readFile(profilePath));
}

function parseProfileUuid(profileDump: string): string {
  // `security cms -D` prints the profile plist; capture group 1 is the UUID value.
  const uuidCapture = profileDump.match(/<key>UUID<\/key>\s*<string>([^<]+)<\/string>/);
  const uuid = uuidCapture?.[1];
  const isUuidMissing = uuid == null || uuid.length == 0;

  if (isUuidMissing) {
    throw new Error('Could not read the UUID from the provisioning profile.');
  }

  return uuid;
}

function parseProfileTeamId(profileDump: string): string {
  // The plist stores the team ID as the first string in the TeamIdentifier array.
  const teamIdCapture = profileDump.match(
    /<key>TeamIdentifier<\/key>\s*<array>\s*<string>([^<]+)<\/string>/,
  );
  const teamId = teamIdCapture?.[1];
  const isTeamIdMissing = teamId == null || teamId.length == 0;

  if (isTeamIdMissing) {
    throw new Error('Could not read the team ID from the provisioning profile.');
  }

  return teamId;
}
