// A store surface is one part of App Store Connect or Google Play that launch keeps
// in line with launch.config.ts. Each surface compares the store with the settings
// file and returns the changes it would make.

import {
  createAppleClient,
  type AppleCredentials,
  type AppleReleaseClient,
} from '#src/apple/client';
import {
  createPlayStoreListingClient,
  type PlayStoreListingClient,
} from '#src/google-play/play-store-listing';
import {
  loadDemoAccountPassword,
  loadGoogleCredentials,
  macosKeychainRunner,
  type KeychainRunner,
} from '#src/keychain';
import type { LaunchSettings } from '#src/settings/launch-settings';
import type { ManualBlocker } from '#src/preflight/manual-blockers';

export type StoreName = ManualBlocker['store'];

/** One field where the store differs from the settings file. */
export interface StoreChange {
  field: string;
  live: string | null;
  planned: string | null;
}

export interface SurfacePlan {
  surface: string;
  store: StoreName;
  changes: StoreChange[];
  manualBlockers: ManualBlocker[];
  applyChanges(): Promise<void>;
}

/** Store clients and secrets, created only when a surface needs them. */
export interface StoreAccess {
  getAppleClient(): Promise<AppleReleaseClient>;
  loadDemoAccountPassword(bundleId: string): Promise<string | null>;
  getPlayStoreListingClient(packageName: string): Promise<PlayStoreListingClient>;
}

export interface StoreSurface {
  name: string;
  store: StoreName;
  /** Returns null when the settings file does not declare this surface. */
  planChanges(settings: LaunchSettings, storeAccess: StoreAccess): Promise<SurfacePlan | null>;
}

export interface StoreAccessDependencies {
  appleCredentials?: AppleCredentials;
  appleFetch?: typeof fetch;
  secrets?: KeychainRunner;
}

export function createStoreAccess(dependencies: StoreAccessDependencies = {}): StoreAccess {
  const secrets = dependencies.secrets ?? macosKeychainRunner;
  let appleClientLoading: Promise<AppleReleaseClient> | undefined;

  return {
    getAppleClient() {
      const startedAppleClientLoading = appleClientLoading;
      const hasStartedAppleClientLoading = startedAppleClientLoading != null;

      if (hasStartedAppleClientLoading) {
        return startedAppleClientLoading;
      }

      appleClientLoading = createAppleClient(
        dependencies.appleCredentials,
        dependencies.appleFetch,
      );

      return appleClientLoading;
    },
    loadDemoAccountPassword(bundleId) {
      return loadDemoAccountPassword(bundleId, secrets);
    },
    async getPlayStoreListingClient(packageName) {
      const serviceAccountKey = await loadGoogleCredentials(packageName, secrets);

      return createPlayStoreListingClient(serviceAccountKey);
    },
  };
}
