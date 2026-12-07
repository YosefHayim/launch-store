// Google Play countries that launch checks against android.countries in launch.config.ts.
// The Play API reads where the production track is available but cannot change it, so a
// difference becomes a manual blocker that points to Play Console.

import type { androidpublisher_v3 } from '@googleapis/androidpublisher';

import {
  createAndroidPublisher,
  requireEditId,
  type PlayEditClient,
} from '#src/google-play/play-releases';
import type { ManualBlocker } from '#src/preflight/manual-blockers';
import type { LaunchSettings } from '#src/settings/launch-settings';
import type { StoreAccess, StoreSurface, SurfacePlan } from '#src/store-sync/store-surface';
import { requireStringList } from '#src/unknown-fields';

const PLAY_COUNTRIES_LABEL = 'android.countries';
const PLAY_PRODUCTION_TRACK = 'production';
const REST_OF_WORLD = 'rest of world';

type TrackCountryAvailability = androidpublisher_v3.Schema$TrackCountryAvailability;

const PLAY_COUNTRIES: ManualBlocker = {
  code: 'PLAY_COUNTRIES',
  store: 'google',
  label: 'Set the Play countries in Play Console',
  detail:
    'The Play API reads country availability but cannot change it. Set it under Production > Countries / regions.',
  url: 'https://play.google.com/console',
  source:
    'https://developers.google.com/android-publisher/api-ref/rest/v3/edits.countryavailability/get',
};

export interface PlayCountriesClient {
  edits: Pick<PlayEditClient['edits'], 'insert'> & {
    countryavailability: {
      /** @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits.countryavailability/get */
      get(countriesLookup: {
        packageName: string;
        editId: string;
        track: string;
      }): Promise<{ data: TrackCountryAvailability }>;
    };
  };
}

/** Two-letter country codes such as US or GB, as Play Console names them. */
export function parsePlayCountries(candidate: unknown): string[] | null {
  const isMissing = candidate == null;

  if (isMissing) {
    return null;
  }

  return requireStringList(candidate, PLAY_COUNTRIES_LABEL);
}

export function createPlayCountriesClient(serviceAccountKey: string): PlayCountriesClient {
  const client = createAndroidPublisher(serviceAccountKey);

  // Adapt overloaded SDK methods to the one call shape this CLI uses.
  return {
    edits: {
      async insert(appPackage) {
        return client.edits.insert(appPackage);
      },
      countryavailability: {
        async get(countriesLookup) {
          const countriesReply = await client.edits.countryavailability.get(countriesLookup);

          return { data: countriesReply.data };
        },
      },
    },
  };
}

export const playCountriesSurface: StoreSurface = {
  name: 'countries',
  store: 'google',
  planChanges: planPlayCountries,
};

async function planPlayCountries(
  settings: LaunchSettings,
  storeAccess: StoreAccess,
): Promise<SurfacePlan | null> {
  const androidApp = settings.android;
  const hasNoAndroidApp = androidApp == null;

  if (hasNoAndroidApp) {
    return null;
  }

  const plannedCountries = androidApp.countries;
  const hasNoPlannedCountries = plannedCountries == null;

  if (hasNoPlannedCountries) {
    return null;
  }

  const packageName = androidApp.packageName;
  const client = await storeAccess.getPlayCountriesClient(packageName);
  // A read-only edit: it is never committed and Play discards it.
  const readEdit = await client.edits.insert({ packageName });
  const liveAvailability = await client.edits.countryavailability.get({
    packageName,
    editId: requireEditId(readEdit),
    track: PLAY_PRODUCTION_TRACK,
  });
  const liveList = listLiveCountries(liveAvailability.data).join(', ');
  const plannedList = [...plannedCountries].sort().join(', ');
  const isCountriesChanged = liveList != plannedList;

  if (!isCountriesChanged) {
    return {
      surface: playCountriesSurface.name,
      store: playCountriesSurface.store,
      changes: [],
      manualBlockers: [],
      applyChanges: rejectCountriesChange,
    };
  }

  let liveLabel: string | null = null;
  const hasLiveCountries = liveList.length > 0;

  if (hasLiveCountries) {
    liveLabel = liveList;
  }

  return {
    surface: playCountriesSurface.name,
    store: playCountriesSurface.store,
    changes: [{ field: PLAY_PRODUCTION_TRACK, live: liveLabel, planned: plannedList }],
    manualBlockers: [PLAY_COUNTRIES],
    applyChanges: rejectCountriesChange,
  };
}

/** Sorted country codes, with rest of world last when Play also offers the app in new countries. */
function listLiveCountries(liveAvailability: TrackCountryAvailability): string[] {
  const liveCountries: string[] = [];

  for (const trackCountry of liveAvailability.countries ?? []) {
    const countryCode = trackCountry.countryCode;
    const hasCountryCode = countryCode != null;

    if (hasCountryCode) {
      liveCountries.push(countryCode);
    }
  }

  liveCountries.sort();
  const isRestOfWorldOn = liveAvailability.restOfWorld == true;

  if (isRestOfWorldOn) {
    liveCountries.push(REST_OF_WORLD);
  }

  return liveCountries;
}

async function rejectCountriesChange(): Promise<void> {
  throw new Error(`${PLAY_COUNTRIES.label}: ${PLAY_COUNTRIES.detail}`);
}
