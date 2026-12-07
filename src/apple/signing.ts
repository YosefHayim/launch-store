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
} from '#src/keychain';
import type { CommandRunner } from '#src/command-runner';
import type { ProvisioningProfileRequest } from '#src/apple/client';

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
  const uuid = findFirstStringAfterKey(profileDump, 'UUID');
  const isUuidMissing = uuid == null;

  if (isUuidMissing) {
    throw new Error('Could not read the UUID from the provisioning profile.');
  }

  return uuid;
}

function parseProfileTeamId(profileDump: string): string {
  // TeamIdentifier is an array; the team ID is its first string.
  const teamId = findFirstStringAfterKey(profileDump, 'TeamIdentifier');
  const isTeamIdMissing = teamId == null;

  if (isTeamIdMissing) {
    throw new Error('Could not read the team ID from the provisioning profile.');
  }

  return teamId;
}

/**
 * `security cms -D` prints the profile as a plist, where each key is followed by its
 * value, for example <key>UUID</key><string>abc</string>. Returns the text of the first
 * <string> after the key, or null when the key or the string is missing.
 */
function findFirstStringAfterKey(profileDump: string, keyName: string): string | null {
  const keyTag = `<key>${keyName}</key>`;
  const keyStart = profileDump.indexOf(keyTag);
  const hasKey = keyStart != -1;

  if (!hasKey) {
    return null;
  }

  const stringOpenTag = '<string>';
  const stringStart = profileDump.indexOf(stringOpenTag, keyStart + keyTag.length);
  const hasString = stringStart != -1;

  if (!hasString) {
    return null;
  }

  const textStart = stringStart + stringOpenTag.length;
  const textEnd = profileDump.indexOf('</string>', textStart);
  const hasClosingTag = textEnd != -1;

  if (!hasClosingTag) {
    return null;
  }

  const stringText = profileDump.slice(textStart, textEnd).trim();
  const hasStringText = stringText.length > 0;

  if (!hasStringText) {
    return null;
  }

  return stringText;
}
