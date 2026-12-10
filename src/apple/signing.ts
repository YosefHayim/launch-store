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
  SECURITY_TOOL_PATH,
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

export interface DistributionCertificate {
  certificateId: string;
  certificateName: string;
  /** The keychain account that holds the private key and certificate as a .p12 file. */
  identityAccount: string;
}

export interface ProfileTarget {
  appName: string;
  bundleId: string;
  bundleIdId: string;
  certificateId: string;
}

export interface AppStoreProfile {
  profileName: string;
  teamId: string;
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

  const bundleIdId = await client.findOrCreateBundleId(
    signingTarget.bundleId,
    signingTarget.appName,
  );
  const certificate = await createDistributionCertificate(client, signingTarget, dependencies);
  const profile = await createAppStoreProfile(
    client,
    {
      appName: signingTarget.appName,
      bundleId: signingTarget.bundleId,
      bundleIdId,
      certificateId: certificate.certificateId,
    },
    dependencies,
  );

  return {
    bundleIdId,
    certificateId: certificate.certificateId,
    certificateName: certificate.certificateName,
    profileName: profile.profileName,
    teamId: profile.teamId,
    identityAccount: certificate.identityAccount,
  };
}

/**
 * Creates a distribution certificate from a new private key, saves both in the keychain
 * as a .p12 file, and imports them so codesign can use them.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-certificates
 */
export async function createDistributionCertificate(
  client: Pick<SigningClient, 'createCertificate'>,
  signingTarget: SigningTarget,
  dependencies: SigningDependencies,
): Promise<DistributionCertificate> {
  const secrets = dependencies.secrets ?? macosKeychainRunner;
  const identityAccount = `ios:${signingTarget.bundleId}:identity`;
  const certificateName = `${signingTarget.appName} Launch Distribution`;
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

    await dependencies.runner.run(
      'openssl',
      [
        'pkcs12',
        '-export',
        '-inkey',
        keyPath,
        '-in',
        certificatePemPath,
        '-out',
        identityPath,
        '-passout',
        'stdin',
      ],
      { stdin: `${passphrase}\n` },
    );

    const identityP12 = (await readFile(identityPath)).toString('base64');

    await saveKeychainSecret(secrets, identityAccount, identityP12);

    // Matches a quote, backslash, or line break, any of which would end the quoted
    // `security -i` path early.
    const isQuotablePath = !/["\\\n]/.test(identityPath);

    if (!isQuotablePath) {
      throw new Error(
        `The signing work folder ${identityPath} has a quote, backslash, or line break.`,
      );
    }

    // The passphrase goes on stdin through `security -i`, so it never shows in the process list.
    await dependencies.runner.run(SECURITY_TOOL_PATH, ['-i'], {
      stdin: `import "${identityPath}" -P ${passphrase} -T /usr/bin/codesign -T /usr/bin/xcodebuild\n`,
    });

    return { certificateId: certificate.id, certificateName, identityAccount };
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

/**
 * Creates an App Store profile for the certificate and installs it where Xcode looks.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-profiles
 */
export async function createAppStoreProfile(
  client: Pick<SigningClient, 'createProfile'>,
  profileTarget: ProfileTarget,
  dependencies: SigningDependencies,
): Promise<AppStoreProfile> {
  const profileName = `${profileTarget.appName} Launch App Store`;
  const xcode = await dependencies.runner.run('xcodebuild', ['-version']);
  const majorVersion = /^Xcode (\d+)\b/m.exec(xcode.stdout)?.[1];
  if (majorVersion == null) {
    throw new Error('Could not determine the Xcode version from xcodebuild -version.');
  }

  // Xcode 16 moved the profile directory; use the location for the selected Xcode.
  const libraryDirectory = join(dependencies.homeDirectory ?? homedir(), 'Library');
  const profilesDirectory =
    Number(majorVersion) >= 16
      ? join(libraryDirectory, 'Developer', 'Xcode', 'UserData', 'Provisioning Profiles')
      : join(libraryDirectory, 'MobileDevice', 'Provisioning Profiles');
  const workDir = await mkdtemp(join(tmpdir(), 'launch-profile-'));

  try {
    const profile = await client.createProfile({
      name: profileName,
      bundleIdId: profileTarget.bundleIdId,
      certificateId: profileTarget.certificateId,
    });
    const profilePath = join(workDir, `${profileTarget.bundleId}.mobileprovision`);

    await writeFile(profilePath, Buffer.from(profile.content, 'base64'));

    const profileDump = await dependencies.runner.run(SECURITY_TOOL_PATH, [
      'cms',
      '-D',
      '-i',
      profilePath,
    ]);
    const uuid = parseProfileUuid(profileDump.stdout);
    const teamId = parseProfileTeamId(profileDump.stdout);
    await installProfile(profilePath, uuid, profilesDirectory);

    return { profileName, teamId };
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

  const keyStringStart = stringStart + stringOpenTag.length;
  const keyStringEnd = profileDump.indexOf('</string>', keyStringStart);
  const hasClosingTag = keyStringEnd != -1;

  if (!hasClosingTag) {
    return null;
  }

  const keyString = profileDump.slice(keyStringStart, keyStringEnd).trim();
  const hasKeyString = keyString.length > 0;

  if (!hasKeyString) {
    return null;
  }

  return keyString;
}
