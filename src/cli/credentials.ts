// launch credentials manages the signing pieces outside an upload: Apple distribution
// certificates, App Store profiles, test devices, and the Play upload keystore.
// Every change asks first; passwords and private keys never reach the output.

import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';

import {
  deleteProvisioningProfile,
  disableDevice,
  listDevices,
  listProvisioningProfiles,
  listSigningCertificates,
  registerDevice,
  revokeSigningCertificate,
  type DeviceRegistration,
  type ProvisioningProfile,
  type RegisteredDevice,
  type SigningCertificate,
} from '#src/apple/signing-credentials';
import type { AppleReleaseClient } from '#src/apple/client';
import {
  createAppStoreProfile,
  ensureSigning,
  type SigningAssets,
  type SigningDependencies,
} from '#src/apple/signing';
import { childProcessRunner, type CommandRunner } from '#src/command-runner';
import { confirmChange } from '#src/confirm-change';
import {
  loadUploadKeystore,
  macosKeychainRunner,
  pairKeystoreWithEnvironmentPasswords,
  saveUploadKeystore,
  type FoundUploadKeystore,
  type KeychainRunner,
} from '#src/keychain';
import { loadLaunchHistory, saveLaunchHistory } from '#src/release/launch-history';
import {
  createUploadKeystore,
  getUploadCertificateFingerprint,
} from '#src/release/upload-keystore';
import {
  loadLaunchSettings,
  requireAndroidApp,
  requireIosApp,
  type LaunchSettings,
} from '#src/settings/launch-settings';
import { createStoreAccess, type StoreAccess } from '#src/store-sync/store-surface';
import { rejectExtraWords, usageError } from '#src/cli/command-arguments';
import { type CliUi, printAgentReport } from '#src/cli/ui';

export type CredentialsTask =
  | { kind: 'certificates'; action: 'list' | 'create' }
  | { kind: 'certificates'; action: 'revoke'; certificateId: string }
  | { kind: 'profiles'; action: 'list' | 'create' }
  | { kind: 'profiles'; action: 'delete'; profileId: string }
  | { kind: 'devices'; action: 'list' }
  | { kind: 'devices'; action: 'register'; deviceRegistration: DeviceRegistration }
  | { kind: 'devices'; action: 'disable'; deviceId: string }
  | { kind: 'keystore'; action: 'status' | 'create' }
  | { kind: 'keystore'; action: 'import'; keystorePath: string };

export interface CredentialsDependencies {
  storeAccess?: StoreAccess;
  runner?: CommandRunner;
  secrets?: KeychainRunner;
  homeDirectory?: string;
  environment?: NodeJS.ProcessEnv;
}

export interface CredentialsCommandRequest {
  ui: CliUi;
  out?: (message: string) => void;
  credentialsTask: CredentialsTask;
  yes: boolean;
  isAgentReportRequested?: boolean;
  settingsPath?: string | undefined;
  dependencies?: CredentialsDependencies;
}

/** What one credentials task prints: the --json fields, or a note and a closing line. */
interface CredentialsReport {
  agentFields: Record<string, unknown>;
  noteTitle: string | null;
  noteLines: string[];
  closingLine: string;
}

/** The upload keystore as status shows it: where it is and its certificate, no passwords. */
interface UploadKeystoreStatus {
  storedIn: FoundUploadKeystore['storedIn'];
  keyAlias: string;
  sha256Fingerprint: string;
}

export function parseCredentialsArguments(commandArguments: string[]) {
  const { values: flags, positionals: words } = parseArgs({
    args: commandArguments,
    allowPositionals: true,
    options: {
      config: { type: 'string' },
      yes: { type: 'boolean', short: 'y', default: false },
      json: { type: 'boolean', default: false },
    },
  });

  return {
    credentialsTask: parseCredentialsTask(words),
    settingsPath: flags.config,
    yes: flags.yes,
    isAgentReportRequested: flags.json,
  };
}

function parseCredentialsTask(words: readonly string[]): CredentialsTask {
  const [kind, ...taskWords] = words;

  switch (kind) {
    case 'certificates':
      return parseCertificatesTask(taskWords);
    case 'profiles':
      return parseProfilesTask(taskWords);
    case 'devices':
      return parseDevicesTask(taskWords);
    case 'keystore':
      return parseKeystoreTask(taskWords);
    default:
      throw usageError('credentials needs certificates, profiles, devices, or keystore.');
  }
}

function parseCertificatesTask(taskWords: readonly string[]): CredentialsTask {
  const [action, certificateId] = taskWords;

  switch (action) {
    case 'list':
    case 'create':
      rejectExtraWords(taskWords, 1);

      return { kind: 'certificates', action };
    case 'revoke':
      rejectExtraWords(taskWords, 2);

      if (certificateId == null) {
        throw usageError('credentials certificates revoke needs a certificate ID.');
      }

      return { kind: 'certificates', action, certificateId };
    default:
      throw usageError('credentials certificates needs list, create, or revoke.');
  }
}

function parseProfilesTask(taskWords: readonly string[]): CredentialsTask {
  const [action, profileId] = taskWords;

  switch (action) {
    case 'list':
    case 'create':
      rejectExtraWords(taskWords, 1);

      return { kind: 'profiles', action };
    case 'delete':
      rejectExtraWords(taskWords, 2);

      if (profileId == null) {
        throw usageError('credentials profiles delete needs a profile ID.');
      }

      return { kind: 'profiles', action, profileId };
    default:
      throw usageError('credentials profiles needs list, create, or delete.');
  }
}

function parseDevicesTask(taskWords: readonly string[]): CredentialsTask {
  const [action, deviceNameOrId, udid] = taskWords;

  switch (action) {
    case 'list':
      rejectExtraWords(taskWords, 1);

      return { kind: 'devices', action };
    case 'register':
      rejectExtraWords(taskWords, 3);

      if (deviceNameOrId == null || udid == null) {
        throw usageError('credentials devices register needs a name and a UDID.');
      }

      return { kind: 'devices', action, deviceRegistration: { name: deviceNameOrId, udid } };
    case 'disable':
      rejectExtraWords(taskWords, 2);

      if (deviceNameOrId == null) {
        throw usageError('credentials devices disable needs a device ID.');
      }

      return { kind: 'devices', action, deviceId: deviceNameOrId };
    default:
      throw usageError('credentials devices needs list, register, or disable.');
  }
}

function parseKeystoreTask(taskWords: readonly string[]): CredentialsTask {
  const [action, keystorePath] = taskWords;

  switch (action) {
    case 'status':
    case 'create':
      rejectExtraWords(taskWords, 1);

      return { kind: 'keystore', action };
    case 'import':
      rejectExtraWords(taskWords, 2);

      if (keystorePath == null) {
        throw usageError('credentials keystore import needs a keystore file.');
      }

      return { kind: 'keystore', action, keystorePath };
    default:
      throw usageError('credentials keystore needs status, create, or import.');
  }
}

export async function runCredentialsCommand(
  credentialsCommand: CredentialsCommandRequest,
): Promise<void> {
  const out = credentialsCommand.out ?? console.log;
  const isAgentReportRequested = credentialsCommand.isAgentReportRequested == true;

  if (!isAgentReportRequested) {
    credentialsCommand.ui.intro('launch credentials');
  }

  const credentialsReport = await runCredentialsTask(credentialsCommand);

  if (isAgentReportRequested) {
    printAgentReport(out, 'credentials', credentialsReport.agentFields);

    return;
  }

  if (credentialsReport.noteLines.length > 0) {
    credentialsCommand.ui.note(
      credentialsReport.noteLines.join('\n'),
      credentialsReport.noteTitle ?? undefined,
    );
  }

  credentialsCommand.ui.outro(credentialsReport.closingLine);
}

function runCredentialsTask(
  credentialsCommand: CredentialsCommandRequest,
): Promise<CredentialsReport> {
  const credentialsTask = credentialsCommand.credentialsTask;

  switch (credentialsTask.kind) {
    case 'certificates':
      return runCertificatesTask(credentialsCommand, credentialsTask);
    case 'profiles':
      return runProfilesTask(credentialsCommand, credentialsTask);
    case 'devices':
      return runDevicesTask(credentialsCommand, credentialsTask);
    case 'keystore':
      return runKeystoreTask(credentialsCommand, credentialsTask);
  }
}

async function runCertificatesTask(
  credentialsCommand: CredentialsCommandRequest,
  certificatesTask: Extract<CredentialsTask, { kind: 'certificates' }>,
): Promise<CredentialsReport> {
  const client = await getAppleClient(credentialsCommand);

  switch (certificatesTask.action) {
    case 'list': {
      const certificates = await listSigningCertificates(client);

      return {
        agentFields: { certificates },
        noteTitle: `${certificates.length} certificates`,
        noteLines: certificates.map(describeSigningCertificate),
        closingLine: 'Read only.',
      };
    }
    case 'create': {
      const settings = await loadLaunchSettings(credentialsCommand.settingsPath);
      const iosApp = requireIosApp(settings);

      await confirmChange(
        { yes: credentialsCommand.yes, confirmation: credentialsCommand.ui },
        `Create a new Apple distribution certificate and App Store profile for ${iosApp.bundleId}?`,
      );

      const signing = await ensureSigning(
        client,
        { appName: iosApp.name, bundleId: iosApp.bundleId },
        createSigningDependencies(credentialsCommand),
      );

      await saveIosSigning(settings, signing);

      return {
        agentFields: { signing },
        noteTitle: 'Signing',
        noteLines: describeSigning(signing),
        closingLine: 'Saved in .launch. The next launch upload signs with it.',
      };
    }
    case 'revoke': {
      const certificateId = certificatesTask.certificateId;
      // Loaded first, so a missing launch.config fails before anything is revoked.
      const settings = await loadLaunchSettings(credentialsCommand.settingsPath);

      await confirmChange(
        { yes: credentialsCommand.yes, confirmation: credentialsCommand.ui },
        `Revoke certificate ${certificateId} in the Apple Developer account?`,
      );
      await revokeSigningCertificate(client, certificateId);
      await forgetRevokedCertificate(settings, certificateId);

      return {
        agentFields: { revokedCertificateId: certificateId },
        noteTitle: null,
        noteLines: [],
        closingLine: `Revoked certificate ${certificateId}.`,
      };
    }
  }
}

async function runProfilesTask(
  credentialsCommand: CredentialsCommandRequest,
  profilesTask: Extract<CredentialsTask, { kind: 'profiles' }>,
): Promise<CredentialsReport> {
  const client = await getAppleClient(credentialsCommand);

  switch (profilesTask.action) {
    case 'list': {
      const profiles = await listProvisioningProfiles(client);

      return {
        agentFields: { profiles },
        noteTitle: `${profiles.length} profiles`,
        noteLines: profiles.map(describeProvisioningProfile),
        closingLine: 'Read only.',
      };
    }
    case 'create': {
      const settings = await loadLaunchSettings(credentialsCommand.settingsPath);
      const iosApp = requireIosApp(settings);
      const launchHistory = await loadLaunchHistory(settings.projectPath);
      const savedSigning = launchHistory.signing?.ios;

      if (savedSigning == null) {
        throw new Error(
          'No saved signing in .launch. Run launch credentials certificates create or launch upload first.',
        );
      }

      await confirmChange(
        { yes: credentialsCommand.yes, confirmation: credentialsCommand.ui },
        `Create a new App Store profile for ${iosApp.bundleId} with certificate ${savedSigning.certificateId}?`,
      );

      const appStoreProfile = await createAppStoreProfile(
        client,
        {
          appName: iosApp.name,
          bundleId: iosApp.bundleId,
          bundleIdId: savedSigning.bundleIdId,
          certificateId: savedSigning.certificateId,
        },
        createSigningDependencies(credentialsCommand),
      );
      const signing: SigningAssets = {
        ...savedSigning,
        profileName: appStoreProfile.profileName,
        teamId: appStoreProfile.teamId,
      };

      await saveIosSigning(settings, signing);

      return {
        agentFields: { signing },
        noteTitle: 'Signing',
        noteLines: describeSigning(signing),
        closingLine: 'Saved in .launch. The next launch upload signs with it.',
      };
    }
    case 'delete': {
      const profileId = profilesTask.profileId;

      await confirmChange(
        { yes: credentialsCommand.yes, confirmation: credentialsCommand.ui },
        `Delete profile ${profileId} in the Apple Developer account?`,
      );
      await deleteProvisioningProfile(client, profileId);

      return {
        agentFields: { deletedProfileId: profileId },
        noteTitle: null,
        noteLines: [],
        closingLine: `Deleted profile ${profileId}.`,
      };
    }
  }
}

async function runDevicesTask(
  credentialsCommand: CredentialsCommandRequest,
  devicesTask: Extract<CredentialsTask, { kind: 'devices' }>,
): Promise<CredentialsReport> {
  const client = await getAppleClient(credentialsCommand);

  switch (devicesTask.action) {
    case 'list': {
      const devices = await listDevices(client);

      return {
        agentFields: { devices },
        noteTitle: `${devices.length} devices`,
        noteLines: devices.map(describeRegisteredDevice),
        closingLine: 'Read only.',
      };
    }
    case 'register': {
      const deviceRegistration = devicesTask.deviceRegistration;

      await confirmChange(
        { yes: credentialsCommand.yes, confirmation: credentialsCommand.ui },
        `Register device ${deviceRegistration.name} (${deviceRegistration.udid})?`,
      );

      const device = await registerDevice(client, deviceRegistration);

      return {
        agentFields: { device },
        noteTitle: null,
        noteLines: [],
        closingLine: `Registered ${describeRegisteredDevice(device)}.`,
      };
    }
    case 'disable': {
      const deviceId = devicesTask.deviceId;

      await confirmChange(
        { yes: credentialsCommand.yes, confirmation: credentialsCommand.ui },
        `Disable device ${deviceId}? Apple has no way to delete a device.`,
      );
      await disableDevice(client, deviceId);

      return {
        agentFields: { disabledDeviceId: deviceId },
        noteTitle: null,
        noteLines: [],
        closingLine: `Disabled device ${deviceId}.`,
      };
    }
  }
}

async function runKeystoreTask(
  credentialsCommand: CredentialsCommandRequest,
  keystoreTask: Extract<CredentialsTask, { kind: 'keystore' }>,
): Promise<CredentialsReport> {
  const settings = await loadLaunchSettings(credentialsCommand.settingsPath);
  const packageName = requireAndroidApp(settings).packageName;
  const secrets = credentialsCommand.dependencies?.secrets ?? macosKeychainRunner;
  const runner = credentialsCommand.dependencies?.runner ?? childProcessRunner;
  const environment = credentialsCommand.dependencies?.environment ?? process.env;
  const foundKeystore = await loadUploadKeystore(packageName, secrets, environment);

  switch (keystoreTask.action) {
    case 'status': {
      if (foundKeystore == null) {
        return {
          agentFields: { uploadKeystore: null },
          noteTitle: null,
          noteLines: [],
          closingLine: `No upload keystore for ${packageName}. Gradle signs with the project's own setup.`,
        };
      }

      const uploadKeystore = await getUploadKeystoreStatus(foundKeystore, runner);

      return {
        agentFields: { uploadKeystore },
        noteTitle: 'Upload keystore',
        noteLines: describeUploadKeystoreStatus(uploadKeystore),
        closingLine: 'Read only.',
      };
    }
    case 'create': {
      requireNoUploadKeystore(packageName, foundKeystore);
      await confirmChange(
        { yes: credentialsCommand.yes, confirmation: credentialsCommand.ui },
        `Create a new Play upload keystore for ${packageName} and save it in the keychain?`,
      );

      const createdKeystore = await createUploadKeystore(settings.name, runner);

      await saveUploadKeystore(packageName, createdKeystore, secrets);

      const uploadKeystore: UploadKeystoreStatus = {
        storedIn: 'keychain',
        keyAlias: createdKeystore.keyAlias,
        sha256Fingerprint: await getUploadCertificateFingerprint(createdKeystore, runner),
      };

      return reportSavedUploadKeystore(
        uploadKeystore,
        'Saved in the keychain. Register this certificate as the upload key in Play Console before the first upload.',
      );
    }
    case 'import': {
      requireNoUploadKeystore(packageName, foundKeystore);

      const keystoreFile = await readFile(keystoreTask.keystorePath);
      const importedKeystore = pairKeystoreWithEnvironmentPasswords(
        keystoreFile.toString('base64'),
        environment,
      );
      // keytool fails here on a wrong password or alias, before anything is saved.
      const sha256Fingerprint = await getUploadCertificateFingerprint(importedKeystore, runner);

      await confirmChange(
        { yes: credentialsCommand.yes, confirmation: credentialsCommand.ui },
        `Save ${keystoreTask.keystorePath} as the Play upload keystore for ${packageName} in the keychain?`,
      );
      await saveUploadKeystore(packageName, importedKeystore, secrets);

      return reportSavedUploadKeystore(
        { storedIn: 'keychain', keyAlias: importedKeystore.keyAlias, sha256Fingerprint },
        'Saved in the keychain. launch upload and launch share sign with it.',
      );
    }
  }
}

function reportSavedUploadKeystore(
  uploadKeystore: UploadKeystoreStatus,
  closingLine: string,
): CredentialsReport {
  return {
    agentFields: { uploadKeystore },
    noteTitle: 'Upload keystore',
    noteLines: describeUploadKeystoreStatus(uploadKeystore),
    closingLine,
  };
}

/** Replacing an upload key needs a reset request in Play Console, so a second one is refused. */
function requireNoUploadKeystore(
  packageName: string,
  foundKeystore: FoundUploadKeystore | null,
): void {
  if (foundKeystore != null) {
    throw new Error(
      `An upload keystore for ${packageName} is already in the ${foundKeystore.storedIn}. Replacing it needs an upload key reset in Play Console.`,
    );
  }
}

async function getUploadKeystoreStatus(
  foundKeystore: FoundUploadKeystore,
  runner: CommandRunner,
): Promise<UploadKeystoreStatus> {
  return {
    storedIn: foundKeystore.storedIn,
    keyAlias: foundKeystore.uploadKeystore.keyAlias,
    sha256Fingerprint: await getUploadCertificateFingerprint(foundKeystore.uploadKeystore, runner),
  };
}

function getAppleClient(
  credentialsCommand: CredentialsCommandRequest,
): Promise<AppleReleaseClient> {
  const storeAccess = credentialsCommand.dependencies?.storeAccess ?? createStoreAccess();

  return storeAccess.getAppleClient();
}

function createSigningDependencies(
  credentialsCommand: CredentialsCommandRequest,
): SigningDependencies {
  const dependencies = credentialsCommand.dependencies ?? {};
  const signingDependencies: SigningDependencies = {
    runner: dependencies.runner ?? childProcessRunner,
    secrets: dependencies.secrets ?? macosKeychainRunner,
  };
  const homeDirectory = dependencies.homeDirectory;

  if (homeDirectory != null) {
    signingDependencies.homeDirectory = homeDirectory;
  }

  return signingDependencies;
}

/** Saves the signing in .launch, where launch upload looks for it. */
async function saveIosSigning(settings: LaunchSettings, signing: SigningAssets): Promise<void> {
  const launchHistory = await loadLaunchHistory(settings.projectPath);

  await saveLaunchHistory(settings.projectPath, {
    ...launchHistory,
    signing: { ...launchHistory.signing, ios: signing },
  });
}

/** Drops the saved signing when it used the revoked certificate, so launch upload makes a new one. */
async function forgetRevokedCertificate(
  settings: LaunchSettings,
  certificateId: string,
): Promise<void> {
  const launchHistory = await loadLaunchHistory(settings.projectPath);
  const savedSigning = launchHistory.signing?.ios;

  if (savedSigning?.certificateId == certificateId) {
    await saveLaunchHistory(settings.projectPath, { ...launchHistory, signing: {} });
  }
}

function describeSigning(signing: SigningAssets): string[] {
  return [
    `Certificate ${signing.certificateName} (${signing.certificateId})`,
    `Profile ${signing.profileName}`,
    `Team ${signing.teamId}`,
  ];
}

function describeSigningCertificate(certificate: SigningCertificate): string {
  return joinKnownParts([
    certificate.displayName,
    certificate.certificateType,
    certificate.id,
    certificate.expirationDate,
  ]);
}

function describeProvisioningProfile(profile: ProvisioningProfile): string {
  return joinKnownParts([
    profile.name,
    profile.profileType,
    profile.profileState,
    profile.id,
    profile.expirationDate,
  ]);
}

function describeRegisteredDevice(device: RegisteredDevice): string {
  return joinKnownParts([device.name, device.deviceClass, device.udid, device.status, device.id]);
}

function describeUploadKeystoreStatus(uploadKeystore: UploadKeystoreStatus): string[] {
  return [
    `Stored in the ${uploadKeystore.storedIn}`,
    `Key alias ${uploadKeystore.keyAlias}`,
    `SHA-256 ${uploadKeystore.sha256Fingerprint}`,
  ];
}

/** One line from the parts Apple returned, skipping the ones it left out. */
function joinKnownParts(parts: (string | null)[]): string {
  const knownParts = parts.filter(function isKnownPart(part) {
    return part != null;
  });

  return knownParts.join(' · ');
}
