import { parseArgs } from 'node:util';

import type { DeviceRegistration } from '#src/apple/signing-credentials';
import type { CommandRunner } from '#src/command-runner';
import type { KeychainRunner } from '#src/keychain';
import type { StoreAccess } from '#src/store-sync/store-surface';
import { rejectExtraWords, usageError } from '#src/cli/command-arguments';
import type { CliUi } from '#src/cli/ui';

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
export interface CredentialsReport {
  agentFields: Record<string, unknown>;
  noteTitle: string | null;
  noteLines: string[];
  closingLine: string;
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
