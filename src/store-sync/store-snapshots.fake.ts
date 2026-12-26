// A store listing and a store surface for snapshot tests: the listing's live app
// names can change between saving a snapshot and restoring it.

import { mock, type Mock } from 'node:test';

import type { AppleStoreListing } from '#src/apple/store-listing/settings';
import type { LaunchSettings } from '#src/settings/launch-settings';
import type { StoreSurface } from '#src/store-sync/store-surface';

export interface FakeListingStore {
  surface: StoreSurface;
  liveNames: Record<string, string>;
  captureLiveSettings: Mock<NonNullable<StoreSurface['captureLiveSettings']>>;
}

/** An App Store listing whose live app names a test can change. */
export function createFakeListingStore(liveNames: Record<string, string>): FakeListingStore {
  const fakeListingStore: FakeListingStore = {
    liveNames,
    captureLiveSettings: mock.fn(async function captureLiveNames() {
      const liveListing: AppleStoreListing = {};

      for (const [locale, liveName] of Object.entries(fakeListingStore.liveNames)) {
        liveListing[locale] = { appInfo: { name: liveName } };
      }

      return { ios: { listing: liveListing } };
    }),
    surface: {
      name: 'storeListing',
      store: 'apple',
      async planChanges(settings) {
        const plannedName = settings.ios?.listing?.['en-US']?.appInfo?.name;
        const hasNoPlannedName = plannedName == null;

        if (hasNoPlannedName) {
          return null;
        }

        const liveName = fakeListingStore.liveNames['en-US'];
        const changes = [];
        const isNameChanging = liveName != plannedName;

        if (isNameChanging) {
          changes.push({ field: 'en-US name', live: liveName ?? null, planned: plannedName });
        }

        return {
          surface: 'storeListing',
          store: 'apple',
          changes,
          manualBlockers: [],
          async applyChanges() {
            fakeListingStore.liveNames['en-US'] = plannedName;
          },
        };
      },
      captureLiveSettings(settings, storeAccess) {
        return fakeListingStore.captureLiveSettings(settings, storeAccess);
      },
    },
  };

  return fakeListingStore;
}

/** A surface launch cannot save, so restoring it is a manual step. */
export const uncapturedSurface: StoreSurface = {
  name: 'testers',
  store: 'apple',
  async planChanges() {
    return {
      surface: 'testers',
      store: 'apple',
      changes: [{ field: 'groups', live: 'Friends', planned: 'Friends, Team' }],
      manualBlockers: [],
      async applyChanges() {},
    };
  },
};

export function createListingSettings(projectPath: string, appName: string): LaunchSettings {
  return {
    name: 'Demo',
    projectPath,
    ios: {
      name: 'Demo',
      bundleId: 'com.demo.app',
      version: '1.0.0',
      buildNumber: 1,
      scheme: 'Demo',
      projectPath: '.',
      listing: { 'en-US': { appInfo: { name: appName } } },
    },
  };
}
