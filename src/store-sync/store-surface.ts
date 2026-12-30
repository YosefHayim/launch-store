// A store surface is one part of App Store Connect or Google Play that launch keeps
// in line with launch.config.ts. Each surface compares the store with the settings
// file and returns the changes it would make.

import { setTimeout } from 'node:timers/promises';

import {
  createAppleClient,
  type AppleClient,
  type AppleRequestClient,
  type AppleReportsClient,
} from '#src/apple/connection/client';
import type { AppleCredentials } from '#src/apple/connection/token';
import {
  createPlayDataSafetyClient,
  type PlayDataSafetyClient,
} from '#src/google-play/data-safety';
import {
  createPlayStoreImagesClient,
  type PlayStoreImagesClient,
} from '#src/google-play/store-images';
import { createPlayTestersClient, type PlayTestersClient } from '#src/google-play/testers';
import { createPlayCountriesClient, type PlayCountriesClient } from '#src/google-play/countries';
import {
  createPlayOneTimeProductsClient,
  type PlayOneTimeProductsClient,
} from '#src/google-play/one-time-products/live-state';
import {
  createPlaySubscriptionsClient,
  type PlaySubscriptionsClient,
} from '#src/google-play/subscriptions/live-state';
import { createPlayReviewsClient, type PlayReviewsClient } from '#src/google-play/reviews';
import { createPlayVitalsClient, type PlayVitalsClient } from '#src/google-play/vitals';
import {
  createPlayStoreListingClient,
  type PlayStoreListingClient,
} from '#src/google-play/store-listing';
import { loadDemoAccountPassword, loadGoogleCredentials } from '#src/store-credentials';
import { macosKeychainRunner, type KeychainRunner } from '#src/keychain';
import type { AndroidAppSettings } from '#src/settings/android-app';
import type { IosAppSettings } from '#src/settings/ios-app';
import type { LaunchSettings } from '#src/settings/launch-settings';
import type { ManualBlocker } from '#src/manual-blocker';

export type StoreName = ManualBlocker['store'];

/** One field where the store differs from the settings file. */
export interface StoreChange {
  field: string;
  live: string | null;
  planned: string | null;
}

/** The changed fields in one line, for the manual step of an item whose changes are not sent. */
export function joinChangedFields(changes: readonly StoreChange[]): string {
  const changedFields = changes.map(function pickField(change) {
    return change.field;
  });

  return changedFields.join(', ');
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
  getAppleClient(): Promise<AppleRequestClient>;
  getAppleReportsClient(): Promise<AppleReportsClient>;
  loadDemoAccountPassword(bundleId: string): Promise<string | null>;
  getPlayStoreListingClient(packageName: string): Promise<PlayStoreListingClient>;
  getPlayStoreImagesClient(packageName: string): Promise<PlayStoreImagesClient>;
  getPlayDataSafetyClient(packageName: string): Promise<PlayDataSafetyClient>;
  getPlayTestersClient(packageName: string): Promise<PlayTestersClient>;
  getPlayOneTimeProductsClient(packageName: string): Promise<PlayOneTimeProductsClient>;
  getPlaySubscriptionsClient(packageName: string): Promise<PlaySubscriptionsClient>;
  getPlayReviewsClient(packageName: string): Promise<PlayReviewsClient>;
  getPlayCountriesClient(packageName: string): Promise<PlayCountriesClient>;
  getPlayVitalsClient(packageName: string): Promise<PlayVitalsClient>;
  appleUploads: AppleUploadAccess;
}

/** What uploading files to App Store Connect needs besides the API client. */
export interface AppleUploadAccess {
  uploadFetch: typeof fetch;
  waitBeforeNextPoll(milliseconds: number): Promise<void>;
}

/** What the stores hold now, in launch.config.ts shape, so a later sync can put it back. */
export interface CapturedStoreSettings {
  ios?: Partial<IosAppSettings>;
  android?: Partial<AndroidAppSettings>;
}

export interface StoreSurface {
  name: string;
  store: StoreName;
  /** Returns null when the settings file does not declare this surface. */
  planChanges(settings: LaunchSettings, storeAccess: StoreAccess): Promise<SurfacePlan | null>;
  /**
   * Reads back everything this surface writes, including locales and products the
   * settings file does not declare. Fields the store has no text for are left out.
   * Surfaces without it are restored by hand.
   */
  captureLiveSettings?(
    settings: LaunchSettings,
    storeAccess: StoreAccess,
  ): Promise<CapturedStoreSettings>;
}

interface StoreAccessDependencies {
  appleCredentials?: AppleCredentials;
  appleFetch?: typeof fetch;
  secrets?: KeychainRunner;
  uploadFetch?: typeof fetch;
  waitBeforeNextPoll?: (milliseconds: number) => Promise<void>;
}

export function createStoreAccess(dependencies: StoreAccessDependencies = {}): StoreAccess {
  const secrets = dependencies.secrets ?? macosKeychainRunner;
  let appleClientLoading: Promise<AppleClient> | undefined;

  // One App Store Connect client serves the JSON API and the report downloads.
  function loadAppleClient(): Promise<AppleClient> {
    const startedAppleClientLoading = appleClientLoading;

    if (startedAppleClientLoading != null) {
      return startedAppleClientLoading;
    }

    appleClientLoading = createAppleClient(dependencies.appleCredentials, dependencies.appleFetch);

    return appleClientLoading;
  }

  return {
    getAppleClient: loadAppleClient,
    getAppleReportsClient: loadAppleClient,
    loadDemoAccountPassword(bundleId) {
      return loadDemoAccountPassword(bundleId, secrets);
    },
    async getPlayStoreListingClient(packageName) {
      const serviceAccountKey = await loadGoogleCredentials(packageName, secrets);

      return createPlayStoreListingClient(serviceAccountKey);
    },
    async getPlayStoreImagesClient(packageName) {
      const serviceAccountKey = await loadGoogleCredentials(packageName, secrets);

      return createPlayStoreImagesClient(serviceAccountKey);
    },
    async getPlayDataSafetyClient(packageName) {
      const serviceAccountKey = await loadGoogleCredentials(packageName, secrets);

      return createPlayDataSafetyClient(serviceAccountKey);
    },
    async getPlayTestersClient(packageName) {
      const serviceAccountKey = await loadGoogleCredentials(packageName, secrets);

      return createPlayTestersClient(serviceAccountKey);
    },
    async getPlayOneTimeProductsClient(packageName) {
      const serviceAccountKey = await loadGoogleCredentials(packageName, secrets);

      return createPlayOneTimeProductsClient(serviceAccountKey);
    },
    async getPlaySubscriptionsClient(packageName) {
      const serviceAccountKey = await loadGoogleCredentials(packageName, secrets);

      return createPlaySubscriptionsClient(serviceAccountKey);
    },
    async getPlayReviewsClient(packageName) {
      const serviceAccountKey = await loadGoogleCredentials(packageName, secrets);

      return createPlayReviewsClient(serviceAccountKey);
    },
    async getPlayCountriesClient(packageName) {
      const serviceAccountKey = await loadGoogleCredentials(packageName, secrets);

      return createPlayCountriesClient(serviceAccountKey);
    },
    async getPlayVitalsClient(packageName) {
      const serviceAccountKey = await loadGoogleCredentials(packageName, secrets);

      return createPlayVitalsClient(serviceAccountKey);
    },
    appleUploads: {
      uploadFetch: dependencies.uploadFetch ?? fetch,
      waitBeforeNextPoll: dependencies.waitBeforeNextPoll ?? waitMilliseconds,
    },
  };
}

async function waitMilliseconds(milliseconds: number): Promise<void> {
  await setTimeout(milliseconds);
}
