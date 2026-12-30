import type { AppleCredentials } from '#src/apple/connection/token';
import type { KeychainRunner } from '#src/keychain';
import { loadExpoAppFields } from '#src/migrate/migrated-setup';
import { pickFields, pickOptionalString, pickString } from '#src/unknown-fields';
import type { CliUi } from '#src/cli/ui';

/** An app that already exists in App Store Connect. */
export interface AppStoreApp {
  name: string;
  bundleId: string;
}

export type ListAppleApps = (credentials: AppleCredentials) => Promise<AppStoreApp[]>;

/** What every init step needs: the terminal, the keychain, and the App Store app list. */
export interface InitSession {
  ui: CliUi;
  cwd: string;
  settingsFileName: string;
  keychainRunner: KeychainRunner;
  listAppleApps: ListAppleApps;
}

/** The IDs and version the project's app.json already holds, each null when it is not there. */
export interface ExpoAppSettings {
  name: string | null;
  version: string | null;
  bundleId: string | null;
  packageName: string | null;
}

export async function loadExpoAppSettings(projectFolder: string): Promise<ExpoAppSettings> {
  const expoFields = await loadExpoAppFields(projectFolder);

  if (expoFields == null) {
    return { name: null, version: null, bundleId: null, packageName: null };
  }

  return {
    name: pickString(expoFields, 'name'),
    version: pickString(expoFields, 'version'),
    bundleId: pickOptionalString(pickFields(expoFields['ios']), 'bundleIdentifier'),
    packageName: pickOptionalString(pickFields(expoFields['android']), 'package'),
  };
}
