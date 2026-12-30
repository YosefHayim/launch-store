import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import type { AppleAppClip } from '#src/apple/app-clips/settings';
import type { AppleGameCenter } from '#src/apple/game-center/settings';
import type { AppleExperiments } from '#src/apple/version-experiments/settings';
import { defineConfig, loadLaunchSettings } from '#src/settings/launch-settings';
import { createLaunchSettingsFileCode } from '#src/settings/settings-file';
import type { AndroidAppSettings } from '#src/settings/android-app';
import type { IosAppSettings } from '#src/settings/ios-app';

test('a written settings file keeps every iOS and Android setting', function keepEverySetting(): void {
  // Required makes this test stop compiling when a new setting is missing here.
  const iosApp: Required<IosAppSettings> = {
    name: 'Demo',
    bundleId: 'com.demo.app',
    version: '1.0.0',
    buildNumber: 3,
    scheme: 'Demo',
    projectPath: '.',
    releaseType: 'manual',
    submissionDetails: { reviewNotes: 'No sign-in needed.' },
    listing: {},
    screenshots: {},
    testers: { Friends: ['tester@example.com'] },
    testflight: { whatToTest: { 'en-US': 'Try the new menu.' }, groups: ['Friends'] },
    inAppPurchases: {},
    subscriptionGroups: {},
    price: { territory: 'USA', amount: '0.99' },
    countries: ['USA'],
    vendorNumber: '12345678',
    accessibility: {},
    walletIds: {},
    euDistribution: {},
    appEvents: {},
    customProductPages: {},
    appClip: { localizations: {} },
    gameCenter: {},
    experiments: {},
  };
  const androidApp: Required<AndroidAppSettings> = {
    name: 'Demo',
    packageName: 'com.demo.app',
    version: '1.0.0',
    versionCode: 7,
    track: 'production',
    projectPath: '.',
    releaseNotes: { 'en-US': 'New menu.' },
    rolloutFraction: 0.5,
    listing: {},
    images: {},
    dataSafety: 'data-safety.csv',
    testers: { alpha: ['testers@example.com'] },
    oneTimeProducts: {},
    subscriptions: {},
    countries: ['US'],
  };
  const settingsFileCode = createLaunchSettingsFileCode({
    name: 'Demo',
    projectPath: '.',
    appVersionSource: 'local',
    ios: iosApp,
    android: androidApp,
  });
  const [iosFileCode = '', androidFileCode = ''] = settingsFileCode.split('  android: {');

  assert.ok(iosFileCode.includes('  appVersionSource: "local",'));

  for (const [settingName, setting] of Object.entries(iosApp)) {
    assert.ok(iosFileCode.includes(`    ${settingName}: ${JSON.stringify(setting)},`), settingName);
  }

  for (const [settingName, setting] of Object.entries(androidApp)) {
    assert.ok(
      androidFileCode.includes(`    ${settingName}: ${JSON.stringify(setting)},`),
      settingName,
    );
  }
});

test('a settings file can have an iOS app and an Android app', function validateBothPlatforms(): void {
  const settings = defineConfig({
    name: 'Demo',
    projectPath: '.',
    ios: {
      name: 'Demo',
      bundleId: 'com.demo.app',
      version: '1.0.0',
      buildNumber: 1,
      scheme: 'Demo',
      projectPath: '.',
    },
    android: {
      name: 'Demo',
      packageName: 'com.demo.app',
      version: '1.0.0',
      versionCode: 1,
      track: 'production',
      projectPath: '.',
    },
  });

  assert.equal(settings.ios?.bundleId, 'com.demo.app');
  assert.equal(settings.android?.versionCode, 1);
});

test('the release type, release notes and rollout fraction are kept, and a wrong fraction is refused', function validateReleaseMetadata(): void {
  const settings = defineConfig({
    name: 'Demo',
    projectPath: '.',
    ios: {
      name: 'Demo',
      bundleId: 'com.demo.app',
      version: '1.0.0',
      buildNumber: 1,
      scheme: 'Demo',
      projectPath: '.',
      releaseType: 'manual',
    },
    android: {
      name: 'Demo',
      packageName: 'com.demo.app',
      version: '1.0.0',
      versionCode: 1,
      track: 'production',
      projectPath: '.',
      releaseNotes: { 'en-US': 'Faster startup.' },
      rolloutFraction: 0.1,
    },
  });

  assert.equal(settings.ios?.releaseType, 'manual');
  assert.deepEqual(settings.android?.releaseNotes, { 'en-US': 'Faster startup.' });
  assert.equal(settings.android?.rolloutFraction, 0.1);
  assert.throws(
    function rejectBadFraction() {
      defineConfig({
        name: 'Demo',
        projectPath: '.',
        android: {
          name: 'Demo',
          packageName: 'com.demo.app',
          version: '1.0.0',
          versionCode: 1,
          track: 'production',
          projectPath: '.',
          rolloutFraction: 1,
        },
      });
    },
    { message: 'android.rolloutFraction must be a number between 0 and 1.' },
  );
});

test('a settings file needs an iOS app or an Android app', function rejectSettingsWithoutPlatforms(): void {
  assert.throws(
    function defineEmpty() {
      defineConfig({ name: 'Demo', projectPath: '.' });
    },
    { message: 'launch.config.ts needs an ios or android block.' },
  );
});

test('a plain TypeScript settings file can be loaded', async function loadPlainSettingsFile(): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'launch-config-'));
  const settingsPath = join(directory, 'launch.config.ts');
  await writeFile(
    settingsPath,
    "export default { name: 'Demo', projectPath: '.', ios: { name: 'Demo', bundleId: 'com.demo.app', version: '1.0.0', buildNumber: 2, scheme: 'Demo', projectPath: '.' } };\n",
    'utf8',
  );
  const settings = await loadLaunchSettings(settingsPath);

  assert.equal(settings.ios?.buildNumber, 2);
});

test('a written settings file has the Android version code', function createAndroidSettingsFileCode(): void {
  const settingsFileCode = createLaunchSettingsFileCode(
    defineConfig({
      name: 'Demo',
      projectPath: '.',
      android: {
        name: 'Demo',
        packageName: 'com.demo.app',
        version: '1.0.0',
        versionCode: 7,
        track: 'internal',
        projectPath: '.',
      },
    }),
  );

  assert.ok(settingsFileCode.includes('versionCode: 7'));
  assert.ok(settingsFileCode.includes("import type { LaunchSettings } from 'launch-store';"));
  assert.ok(settingsFileCode.includes('} satisfies LaunchSettings;'));
});

test('a written settings file loads back with its TestFlight details and vendor number', async function loadWrittenSettingsFile(): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'launch-config-'));
  const settingsPath = join(directory, 'launch.config.ts');
  const settings = defineConfig({
    name: 'Demo',
    projectPath: '.',
    ios: {
      name: 'Demo',
      bundleId: 'com.demo.app',
      version: '1.0.0',
      buildNumber: 3,
      scheme: 'Demo',
      projectPath: '.',
      testflight: { whatToTest: { 'en-US': 'Try the new menu.' }, groups: ['Friends'] },
      vendorNumber: '12345678',
    },
  });

  await writeFile(settingsPath, createLaunchSettingsFileCode(settings), 'utf8');
  const loadedSettings = await loadLaunchSettings(settingsPath);

  assert.deepEqual(loadedSettings, settings);
});

test('a written settings file keepsthe store listing of both apps', function createListingSettingsFileCode(): void {
  const settingsFileCode = createLaunchSettingsFileCode(
    defineConfig({
      name: 'Demo',
      projectPath: '.',
      ios: {
        name: 'Demo',
        bundleId: 'com.demo.app',
        version: '1.0.0',
        buildNumber: 1,
        scheme: 'Demo',
        projectPath: '.',
        listing: { 'en-US': { appInfo: { subtitle: 'Calm puzzles' } } },
      },
      android: {
        name: 'Demo',
        packageName: 'com.demo.app',
        version: '1.0.0',
        versionCode: 7,
        track: 'internal',
        projectPath: '.',
        listing: { 'en-US': { title: 'Demo Puzzle' } },
      },
    }),
  );

  assert.ok(
    settingsFileCode.includes('listing: {"en-US":{"appInfo":{"subtitle":"Calm puzzles"}}},'),
  );
  assert.ok(settingsFileCode.includes('listing: {"en-US":{"title":"Demo Puzzle"}},'));
});

test('a written settings file keepsthe store images of both apps', function createImageSettingsFileCode(): void {
  const settingsFileCode = createLaunchSettingsFileCode(
    defineConfig({
      name: 'Demo',
      projectPath: '.',
      ios: {
        name: 'Demo',
        bundleId: 'com.demo.app',
        version: '1.0.0',
        buildNumber: 1,
        scheme: 'Demo',
        projectPath: '.',
        screenshots: { 'en-US': { APP_IPHONE_67: ['shots/home.png'] } },
      },
      android: {
        name: 'Demo',
        packageName: 'com.demo.app',
        version: '1.0.0',
        versionCode: 7,
        track: 'internal',
        projectPath: '.',
        images: { 'en-US': { icon: ['icon.png'] } },
      },
    }),
  );

  assert.ok(
    settingsFileCode.includes('screenshots: {"en-US":{"APP_IPHONE_67":["shots/home.png"]}},'),
  );
  assert.ok(settingsFileCode.includes('images: {"en-US":{"icon":["icon.png"]}},'));
});

test('a written settings file keepsthe Play data safety CSV path', function createDataSafetySettingsFileCode(): void {
  const settingsFileCode = createLaunchSettingsFileCode(
    defineConfig({
      name: 'Demo',
      projectPath: '.',
      android: {
        name: 'Demo',
        packageName: 'com.demo.app',
        version: '1.0.0',
        versionCode: 7,
        track: 'internal',
        projectPath: '.',
        dataSafety: 'store/data-safety.csv',
      },
    }),
  );

  assert.ok(settingsFileCode.includes('dataSafety: "store/data-safety.csv",'));
});

test('a written settings file keepsthe testers of both apps', function createTestersSettingsFileCode(): void {
  const settingsFileCode = createLaunchSettingsFileCode(
    defineConfig({
      name: 'Demo',
      projectPath: '.',
      ios: {
        name: 'Demo',
        bundleId: 'com.demo.app',
        version: '1.0.0',
        buildNumber: 1,
        scheme: 'Demo',
        projectPath: '.',
        testers: { Friends: ['a@demo.app'] },
      },
      android: {
        name: 'Demo',
        packageName: 'com.demo.app',
        version: '1.0.0',
        versionCode: 7,
        track: 'internal',
        projectPath: '.',
        testers: { internal: ['team@googlegroups.com'] },
      },
    }),
  );

  assert.ok(settingsFileCode.includes('testers: {"Friends":["a@demo.app"]},'));
  assert.ok(settingsFileCode.includes('testers: {"internal":["team@googlegroups.com"]},'));
});

test('a written settings file keepsthe Play subscriptions', function createSubscriptionsSettingsFileCode(): void {
  const settingsFileCode = createLaunchSettingsFileCode(
    defineConfig({
      name: 'Demo',
      projectPath: '.',
      android: {
        name: 'Demo',
        packageName: 'com.demo.app',
        version: '1.0.0',
        versionCode: 7,
        track: 'internal',
        projectPath: '.',
        subscriptions: {
          premium: {
            listings: { 'en-US': { title: 'Premium', description: 'Every feature.' } },
            basePlans: {
              monthly: {
                period: 'P1M',
                price: { currency: 'USD', amount: '4.99' },
                freeTrial: 'P1W',
              },
            },
          },
        },
      },
    }),
  );

  assert.ok(
    settingsFileCode.includes(
      'subscriptions: {"premium":{"listings":{"en-US":{"title":"Premium","description":"Every feature."}},"basePlans":{"monthly":{"period":"P1M","price":{"currency":"USD","amount":"4.99"},"freeTrial":"P1W"}}}},',
    ),
  );
});

test('a written settings file keepsthe Play one-time products', function createOneTimeProductsSettingsFileCode(): void {
  const settingsFileCode = createLaunchSettingsFileCode(
    defineConfig({
      name: 'Demo',
      projectPath: '.',
      android: {
        name: 'Demo',
        packageName: 'com.demo.app',
        version: '1.0.0',
        versionCode: 7,
        track: 'internal',
        projectPath: '.',
        oneTimeProducts: {
          coins_100: {
            listings: { 'en-US': { title: '100 coins', description: 'A bag of coins.' } },
            price: { currency: 'USD', amount: '0.99' },
          },
        },
      },
    }),
  );

  assert.ok(
    settingsFileCode.includes(
      'oneTimeProducts: {"coins_100":{"listings":{"en-US":{"title":"100 coins","description":"A bag of coins."}},"price":{"currency":"USD","amount":"0.99"}}},',
    ),
  );
});

test('a written settings file keepsthe App Store in-app purchases', function createInAppPurchasesSettingsFileCode(): void {
  const settingsFileCode = createLaunchSettingsFileCode(
    defineConfig({
      name: 'Demo',
      projectPath: '.',
      ios: {
        name: 'Demo',
        bundleId: 'com.demo.app',
        version: '1.0.0',
        buildNumber: 1,
        scheme: 'Demo',
        projectPath: '.',
        inAppPurchases: {
          coins_100: {
            type: 'CONSUMABLE',
            referenceName: '100 coins',
            localizations: { 'en-US': { name: '100 coins', description: 'A bag of coins.' } },
            price: { territory: 'USA', amount: '0.99' },
          },
        },
      },
    }),
  );

  assert.ok(
    settingsFileCode.includes(
      'inAppPurchases: {"coins_100":{"type":"CONSUMABLE","referenceName":"100 coins","localizations":{"en-US":{"name":"100 coins","description":"A bag of coins."}},"price":{"territory":"USA","amount":"0.99"}}},',
    ),
  );
});

test('a written settings file keepsthe App Store subscription groups', function createSubscriptionGroupsSettingsFileCode(): void {
  const settingsFileCode = createLaunchSettingsFileCode(
    defineConfig({
      name: 'Demo',
      projectPath: '.',
      ios: {
        name: 'Demo',
        bundleId: 'com.demo.app',
        version: '1.0.0',
        buildNumber: 1,
        scheme: 'Demo',
        projectPath: '.',
        subscriptionGroups: {
          Premium: {
            localizations: { 'en-US': { name: 'Premium' } },
            subscriptions: {
              monthly: {
                referenceName: 'Monthly',
                period: 'ONE_MONTH',
                localizations: { 'en-US': { name: 'Monthly', description: 'Every month.' } },
                price: { territory: 'USA', amount: '4.99' },
                introductoryOffer: {
                  mode: 'FREE_TRIAL',
                  duration: 'ONE_WEEK',
                  periods: 1,
                  amount: null,
                },
              },
            },
          },
        },
      },
    }),
  );

  assert.ok(
    settingsFileCode.includes(
      'subscriptionGroups: {"Premium":{"localizations":{"en-US":{"name":"Premium"}},"subscriptions":{"monthly":{"referenceName":"Monthly","period":"ONE_MONTH","localizations":{"en-US":{"name":"Monthly","description":"Every month."}},"price":{"territory":"USA","amount":"4.99"},"introductoryOffer":{"mode":"FREE_TRIAL","duration":"ONE_WEEK","periods":1,"amount":null}}}}},',
    ),
  );
});

test('a written settings file keepsthe App Store app price', function createAppPriceSettingsFileCode(): void {
  const settingsFileCode = createLaunchSettingsFileCode(
    defineConfig({
      name: 'Demo',
      projectPath: '.',
      ios: {
        name: 'Demo',
        bundleId: 'com.demo.app',
        version: '1.0.0',
        buildNumber: 1,
        scheme: 'Demo',
        projectPath: '.',
        price: { territory: 'USA', amount: '1.99' },
      },
    }),
  );

  assert.ok(settingsFileCode.includes('price: {"territory":"USA","amount":"1.99"},'));
});

test('a written settings file keepsthe store countries', function createCountriesSettingsFileCode(): void {
  const settingsFileCode = createLaunchSettingsFileCode(
    defineConfig({
      name: 'Demo',
      projectPath: '.',
      ios: {
        name: 'Demo',
        bundleId: 'com.demo.app',
        version: '1.0.0',
        buildNumber: 1,
        scheme: 'Demo',
        projectPath: '.',
        countries: ['USA', 'GBR'],
      },
      android: {
        name: 'Demo',
        packageName: 'com.demo.app',
        version: '1.0.0',
        versionCode: 7,
        track: 'internal',
        projectPath: '.',
        countries: ['US'],
      },
    }),
  );

  assert.ok(settingsFileCode.includes('countries: ["USA","GBR"],'));
  assert.ok(settingsFileCode.includes('countries: ["US"],'));
});

test('a written settings file keepsthe accessibility labels', function createAccessibilitySettingsFileCode(): void {
  const settingsFileCode = createLaunchSettingsFileCode(
    defineConfig({
      name: 'Demo',
      projectPath: '.',
      ios: {
        name: 'Demo',
        bundleId: 'com.demo.app',
        version: '1.0.0',
        buildNumber: 1,
        scheme: 'Demo',
        projectPath: '.',
        accessibility: { IPHONE: ['supportsVoiceover'], IPAD: [] },
      },
    }),
  );

  assert.ok(
    settingsFileCode.includes('accessibility: {"IPHONE":["supportsVoiceover"],"IPAD":[]},'),
  );
});

test('a written settings file keepsthe Wallet IDs', function createWalletIdsSettingsFileCode(): void {
  const settingsFileCode = createLaunchSettingsFileCode(
    defineConfig({
      name: 'Demo',
      projectPath: '.',
      ios: {
        name: 'Demo',
        bundleId: 'com.demo.app',
        version: '1.0.0',
        buildNumber: 1,
        scheme: 'Demo',
        projectPath: '.',
        walletIds: { passTypeIds: { 'pass.com.demo.app': 'Demo Pass' } },
      },
    }),
  );

  assert.ok(
    settingsFileCode.includes('walletIds: {"passTypeIds":{"pass.com.demo.app":"Demo Pass"}},'),
  );
});

test('a written settings file keepsthe EU distribution settings', function createEuDistributionSettingsFileCode(): void {
  const settingsFileCode = createLaunchSettingsFileCode(
    defineConfig({
      name: 'Demo',
      projectPath: '.',
      ios: {
        name: 'Demo',
        bundleId: 'com.demo.app',
        version: '1.0.0',
        buildNumber: 1,
        scheme: 'Demo',
        projectPath: '.',
        euDistribution: { catalogUrl: 'https://apps.demo.com/catalog.json' },
      },
    }),
  );

  assert.ok(
    settingsFileCode.includes(
      'euDistribution: {"catalogUrl":"https://apps.demo.com/catalog.json"},',
    ),
  );
});

test('a written settings file keepsthe in-app events', function createAppEventsSettingsFileCode(): void {
  const summerSchedule = {
    territories: ['USA'],
    publishStart: '2027-06-01T09:00:00Z',
    eventStart: '2027-06-02T09:00:00Z',
    eventEnd: '2027-06-09T09:00:00Z',
  };
  const englishCard = {
    name: 'Summer Cup',
    shortDescription: 'Play',
    longDescription: 'Win prizes.',
  };
  const settingsFileCode = createLaunchSettingsFileCode(
    defineConfig({
      name: 'Demo',
      projectPath: '.',
      ios: {
        name: 'Demo',
        bundleId: 'com.demo.app',
        version: '1.0.0',
        buildNumber: 1,
        scheme: 'Demo',
        projectPath: '.',
        appEvents: {
          'summer-cup': {
            badge: 'COMPETITION',
            purpose: 'ATTRACT_NEW_USERS',
            territorySchedules: [summerSchedule],
            localizations: { 'en-US': englishCard },
          },
        },
      },
    }),
  );
  const plannedAppEvents = {
    'summer-cup': {
      badge: 'COMPETITION',
      purpose: 'ATTRACT_NEW_USERS',
      territorySchedules: [summerSchedule],
      localizations: { 'en-US': englishCard },
    },
  };

  assert.ok(settingsFileCode.includes(`appEvents: ${JSON.stringify(plannedAppEvents)},`));
});

test('a written settings file keepsthe custom product pages', function createCustomProductPagesSettingsFileCode(): void {
  const plannedCustomProductPages = {
    'winter-sale': {
      localizations: { 'en-US': { promotionalText: 'Save on every winter plan.' } },
      visible: true,
      deepLink: 'demo://winter-sale',
    },
  };
  const settingsFileCode = createLaunchSettingsFileCode(
    defineConfig({
      name: 'Demo',
      projectPath: '.',
      ios: {
        name: 'Demo',
        bundleId: 'com.demo.app',
        version: '1.0.0',
        buildNumber: 1,
        scheme: 'Demo',
        projectPath: '.',
        customProductPages: plannedCustomProductPages,
      },
    }),
  );

  assert.ok(
    settingsFileCode.includes(`customProductPages: ${JSON.stringify(plannedCustomProductPages)},`),
  );
});

test('a written settings file keepsthe App Clip card', function createAppClipSettingsFileCode(): void {
  const plannedAppClip: AppleAppClip = {
    localizations: { 'en-US': { subtitle: 'Order a coffee in seconds.' } },
    action: 'OPEN',
  };
  const settingsFileCode = createLaunchSettingsFileCode(
    defineConfig({
      name: 'Demo',
      projectPath: '.',
      ios: {
        name: 'Demo',
        bundleId: 'com.demo.app',
        version: '1.0.0',
        buildNumber: 1,
        scheme: 'Demo',
        projectPath: '.',
        appClip: plannedAppClip,
      },
    }),
  );

  assert.ok(settingsFileCode.includes(`appClip: ${JSON.stringify(plannedAppClip)},`));
});

test('a written settings file keepsthe Game Center achievements and leaderboards', function createGameCenterSettingsFileCode(): void {
  const plannedGameCenter: AppleGameCenter = {
    achievements: {
      'first-win': {
        referenceName: 'First win',
        points: 10,
        showBeforeEarned: true,
        repeatable: false,
        localizations: {
          'en-US': {
            name: 'First win',
            beforeEarnedDescription: 'Win one game.',
            afterEarnedDescription: 'You won your first game.',
          },
        },
      },
    },
  };
  const settingsFileCode = createLaunchSettingsFileCode(
    defineConfig({
      name: 'Demo',
      projectPath: '.',
      ios: {
        name: 'Demo',
        bundleId: 'com.demo.app',
        version: '1.0.0',
        buildNumber: 1,
        scheme: 'Demo',
        projectPath: '.',
        gameCenter: plannedGameCenter,
      },
    }),
  );

  assert.ok(settingsFileCode.includes(`gameCenter: ${JSON.stringify(plannedGameCenter)},`));
});

test('a written settings file keepsthe product page tests', function createExperimentsSettingsFileCode(): void {
  const plannedExperiments: AppleExperiments = {
    'icon-test': {
      trafficProportion: 30,
      treatments: { 'Blue icon': { appIconName: 'AppIconBlue' } },
      started: true,
    },
  };
  const settingsFileCode = createLaunchSettingsFileCode(
    defineConfig({
      name: 'Demo',
      projectPath: '.',
      ios: {
        name: 'Demo',
        bundleId: 'com.demo.app',
        version: '1.0.0',
        buildNumber: 1,
        scheme: 'Demo',
        projectPath: '.',
        experiments: plannedExperiments,
      },
    }),
  );

  assert.ok(settingsFileCode.includes(`experiments: ${JSON.stringify(plannedExperiments)},`));
});

test('Play testers in the settings file must be lists', function rejectPlayTestersSettings(): void {
  assert.throws(
    function defineBadPlayTesters() {
      return defineConfig({
        name: 'Demo',
        projectPath: '.',
        android: {
          name: 'Demo',
          packageName: 'com.demo.app',
          version: '1.0.0',
          versionCode: 7,
          track: 'internal',
          projectPath: '.',
          testers: { internal: 'team' as unknown as string[] },
        },
      });
    },
    { message: 'android.testers.internal must be a list of text.' },
  );
});

test('the path of the Play data safety file must be text', function rejectDataSafetyPath(): void {
  assert.throws(
    function defineBadDataSafety() {
      return defineConfig({
        name: 'Demo',
        projectPath: '.',
        android: {
          name: 'Demo',
          packageName: 'com.demo.app',
          version: '1.0.0',
          versionCode: 7,
          track: 'internal',
          projectPath: '.',
          dataSafety: 42 as unknown as string,
        },
      });
    },
    { message: 'android.dataSafety is required.' },
  );
});
