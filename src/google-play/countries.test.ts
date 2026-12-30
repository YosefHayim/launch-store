import assert from 'node:assert/strict';
import test from 'node:test';

import {
  parsePlayCountries,
  playCountriesSurface,
  type PlayCountriesClient,
} from '#src/google-play/countries';
import type { LaunchSettings } from '#src/settings/launch-settings';
import { createFakeStoreAccess } from '#src/store-sync/store-access.fake';

function createCountriesSettings(countries: string[]): LaunchSettings {
  return {
    name: 'Demo',
    projectPath: '.',
    android: {
      name: 'Demo',
      packageName: 'com.demo.app',
      version: '1.0.0',
      versionCode: 1,
      track: 'production',
      projectPath: '.',
      countries,
    },
  };
}

function createFakePlayStore(): { client: PlayCountriesClient; calls: string[] } {
  const calls: string[] = [];
  const client: PlayCountriesClient = {
    edits: {
      async insert() {
        calls.push('insert edit-1');

        return { data: { id: 'edit-1' } };
      },
      countryavailability: {
        async get({ editId, track }) {
          calls.push(`get ${editId} ${track}`);

          return {
            data: { countries: [{ countryCode: 'US' }, { countryCode: 'GB' }], restOfWorld: false },
          };
        },
      },
    },
  };

  return { client, calls };
}

test('parsePlayCountries reads a list of country codes', function parseCountries(): void {
  assert.deepEqual(parsePlayCountries(['US']), ['US']);
  assert.equal(parsePlayCountries(undefined), undefined);
  assert.throws(
    function parseBadCountries() {
      return parsePlayCountries('US');
    },
    { message: 'android.countries must be a list of text.' },
  );
});

test('play countries plan has no changes when the production countries match', async function planMatchingCountries(): Promise<void> {
  const playStore = createFakePlayStore();
  const surfacePlan = await playCountriesSurface.planChanges(
    createCountriesSettings(['US', 'GB']),
    createFakeStoreAccess({ playCountriesClient: playStore.client }),
  );

  assert.deepEqual(surfacePlan?.changes, []);
  assert.deepEqual(surfacePlan?.manualBlockers, []);
  assert.deepEqual(playStore.calls, ['insert edit-1', 'get edit-1 production']);
});

test('country codes in lower case match the same countries in Play', async function planLowerCaseCountries(): Promise<void> {
  const playStore = createFakePlayStore();
  const surfacePlan = await playCountriesSurface.planChanges(
    createCountriesSettings(['us', 'GB']),
    createFakeStoreAccess({ playCountriesClient: playStore.client }),
  );

  assert.deepEqual(surfacePlan?.changes, []);
});

test('rest of world still matches when Play offers the app in new countries', async function planRestOfWorld(): Promise<void> {
  const playStore = createFakePlayStore();

  playStore.client.edits.countryavailability.get = async function getEveryCountry() {
    return { data: { countries: [{ countryCode: 'US' }], restOfWorld: true } };
  };

  const surfacePlan = await playCountriesSurface.planChanges(
    createCountriesSettings(['rest of world', 'us']),
    createFakeStoreAccess({ playCountriesClient: playStore.client }),
  );

  assert.deepEqual(surfacePlan?.changes, []);
});

test('play countries plan turns a difference into a Play Console blocker', async function planChangedCountries(): Promise<void> {
  const playStore = createFakePlayStore();
  const surfacePlan = await playCountriesSurface.planChanges(
    createCountriesSettings(['US', 'DE']),
    createFakeStoreAccess({ playCountriesClient: playStore.client }),
  );

  assert.deepEqual(surfacePlan?.changes, [
    { field: 'production', live: 'GB, US', planned: 'DE, US' },
  ]);
  assert.equal(surfacePlan?.manualBlockers[0]?.code, 'PLAY_COUNTRIES');
  await assert.rejects(surfacePlan?.applyChanges() ?? Promise.resolve(), {
    message:
      'Set the Play countries in Play Console: The Play API reads country availability but cannot change it. Set it under Production > Countries / regions.',
  });
});
