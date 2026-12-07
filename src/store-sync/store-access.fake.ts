// A StoreAccess for tests: each store client a test does not hand in fails loudly.

import type { AppleReleaseClient, AppleReportsClient } from '#src/apple/client';
import type { PlayDataSafetyClient } from '#src/google-play/play-data-safety';
import type { PlayStoreImagesClient } from '#src/google-play/play-store-images';
import type { PlayStoreListingClient } from '#src/google-play/play-store-listing';
import type { PlayTestersClient } from '#src/google-play/play-testers';
import type { PlayOneTimeProductsClient } from '#src/google-play/play-one-time-products';
import type { PlaySubscriptionsClient } from '#src/google-play/play-subscriptions';
import type { PlayReviewsClient } from '#src/google-play/play-reviews';
import type { PlayCountriesClient } from '#src/google-play/play-countries';
import type { PlayVitalsClient } from '#src/google-play/play-vitals';
import type { StoreAccess } from '#src/store-sync/store-surface';

export interface FakeStoreClients {
  appleClient?: AppleReleaseClient;
  appleReportsClient?: AppleReportsClient;
  demoAccountPassword?: string;
  playStoreListingClient?: PlayStoreListingClient;
  playStoreImagesClient?: PlayStoreImagesClient;
  playDataSafetyClient?: PlayDataSafetyClient;
  playTestersClient?: PlayTestersClient;
  playOneTimeProductsClient?: PlayOneTimeProductsClient;
  playSubscriptionsClient?: PlaySubscriptionsClient;
  playReviewsClient?: PlayReviewsClient;
  playCountriesClient?: PlayCountriesClient;
  playVitalsClient?: PlayVitalsClient;
  uploadFetch?: typeof fetch;
}

export function createFakeStoreAccess(storeClients: FakeStoreClients = {}): StoreAccess {
  return {
    async getAppleClient() {
      const appleClient = storeClients.appleClient;
      const hasNoAppleClient = appleClient == null;

      if (hasNoAppleClient) {
        throw new Error('App Store Connect is not used in this test.');
      }

      return appleClient;
    },
    async getAppleReportsClient() {
      const appleReportsClient = storeClients.appleReportsClient;
      const hasNoAppleReportsClient = appleReportsClient == null;

      if (hasNoAppleReportsClient) {
        throw new Error('App Store Connect reports are not used in this test.');
      }

      return appleReportsClient;
    },
    async loadDemoAccountPassword() {
      return storeClients.demoAccountPassword ?? null;
    },
    async getPlayStoreListingClient() {
      const playStoreListingClient = storeClients.playStoreListingClient;
      const hasNoPlayStoreListingClient = playStoreListingClient == null;

      if (hasNoPlayStoreListingClient) {
        throw new Error('The Play listing is not used in this test.');
      }

      return playStoreListingClient;
    },
    async getPlayStoreImagesClient() {
      const playStoreImagesClient = storeClients.playStoreImagesClient;
      const hasNoPlayStoreImagesClient = playStoreImagesClient == null;

      if (hasNoPlayStoreImagesClient) {
        throw new Error('Play images are not used in this test.');
      }

      return playStoreImagesClient;
    },
    async getPlayDataSafetyClient() {
      const playDataSafetyClient = storeClients.playDataSafetyClient;
      const hasNoPlayDataSafetyClient = playDataSafetyClient == null;

      if (hasNoPlayDataSafetyClient) {
        throw new Error('Play data safety is not used in this test.');
      }

      return playDataSafetyClient;
    },
    async getPlayTestersClient() {
      const playTestersClient = storeClients.playTestersClient;
      const hasNoPlayTestersClient = playTestersClient == null;

      if (hasNoPlayTestersClient) {
        throw new Error('Play testers are not used in this test.');
      }

      return playTestersClient;
    },
    async getPlayOneTimeProductsClient() {
      const playOneTimeProductsClient = storeClients.playOneTimeProductsClient;
      const hasNoPlayOneTimeProductsClient = playOneTimeProductsClient == null;

      if (hasNoPlayOneTimeProductsClient) {
        throw new Error('Play one-time products are not used in this test.');
      }

      return playOneTimeProductsClient;
    },
    async getPlaySubscriptionsClient() {
      const playSubscriptionsClient = storeClients.playSubscriptionsClient;
      const hasNoPlaySubscriptionsClient = playSubscriptionsClient == null;

      if (hasNoPlaySubscriptionsClient) {
        throw new Error('Play subscriptions are not used in this test.');
      }

      return playSubscriptionsClient;
    },
    async getPlayReviewsClient() {
      const playReviewsClient = storeClients.playReviewsClient;
      const hasNoPlayReviewsClient = playReviewsClient == null;

      if (hasNoPlayReviewsClient) {
        throw new Error('Play reviews are not used in this test.');
      }

      return playReviewsClient;
    },
    async getPlayCountriesClient() {
      const playCountriesClient = storeClients.playCountriesClient;
      const hasNoPlayCountriesClient = playCountriesClient == null;

      if (hasNoPlayCountriesClient) {
        throw new Error('Play countries are not used in this test.');
      }

      return playCountriesClient;
    },
    async getPlayVitalsClient() {
      const playVitalsClient = storeClients.playVitalsClient;
      const hasNoPlayVitalsClient = playVitalsClient == null;

      if (hasNoPlayVitalsClient) {
        throw new Error('Play vitals are not used in this test.');
      }

      return playVitalsClient;
    },
    appleUploads: {
      uploadFetch: pickUploadFetch(storeClients),
      async waitBeforeNextPoll() {},
    },
  };
}

function pickUploadFetch(storeClients: FakeStoreClients): typeof fetch {
  const uploadFetch = storeClients.uploadFetch;
  const hasUploadFetch = uploadFetch != null;

  if (hasUploadFetch) {
    return uploadFetch;
  }

  return rejectUnexpectedUpload;
}

async function rejectUnexpectedUpload(): Promise<Response> {
  throw new Error('No upload is expected in this test.');
}
