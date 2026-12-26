// launch.config.ts is plain data. Node 24 runs the TypeScript file directly.

import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  parseSubmissionDetails,
  type SubmissionDetailsSettings,
} from '#src/apple/submission-details';
import { parseAppleScreenshots, type AppleScreenshots } from '#src/apple/app-screenshots';
import { parseAppleBetaTesters, type AppleBetaTesters } from '#src/apple/beta-testers';
import { parseTestFlightSettings, type TestFlightSettings } from '#src/apple/testflight';
import { parseAppleInAppPurchases, type AppleInAppPurchases } from '#src/apple/in-app-purchases';
import { parseAppleAppPrice, type ApplePrice } from '#src/apple/prices';
import { parseAppleCountries } from '#src/apple/app-availability';
import {
  parseAppleAccessibility,
  type AppleAccessibility,
} from '#src/apple/accessibility-declarations';
import { parseAppleWalletIds, type AppleWalletIds } from '#src/apple/wallet-ids';
import { parseAppleEuDistribution, type AppleEuDistribution } from '#src/apple/eu-distribution';
import { parseAppleAppEvents, type AppleAppEvents } from '#src/apple/app-events';
import {
  parseAppleCustomProductPages,
  type AppleCustomProductPages,
} from '#src/apple/custom-product-pages';
import { parseAppleAppClip, type AppleAppClip } from '#src/apple/app-clips';
import { parseAppleGameCenter, type AppleGameCenter } from '#src/apple/game-center';
import { parseAppleExperiments, type AppleExperiments } from '#src/apple/version-experiments';
import {
  parseAppleSubscriptionGroups,
  type AppleSubscriptionGroups,
} from '#src/apple/subscriptions';
import { parseAppleStoreListing, type AppleStoreListing } from '#src/apple/store-listing';
import { parsePlayStoreImages, type PlayStoreImages } from '#src/google-play/play-store-images';
import { parsePlayTesters, type PlayTesters } from '#src/google-play/play-testers';
import { parsePlayCountries } from '#src/google-play/play-countries';
import {
  parsePlayOneTimeProducts,
  type PlayOneTimeProducts,
} from '#src/google-play/play-one-time-products';
import { parsePlayStoreListing, type PlayStoreListing } from '#src/google-play/play-store-listing';
import {
  parsePlaySubscriptions,
  type PlaySubscriptions,
} from '#src/google-play/play-subscriptions';
import { requireFields, requireString } from '#src/unknown-fields';

export type Platform = 'ios' | 'android';

export type AppReleaseType = 'manual' | 'afterApproval';

export interface IosAppSettings {
  name: string;
  bundleId: string;
  version: string;
  buildNumber: number;
  scheme: string;
  projectPath: string;
  releaseType?: AppReleaseType;
  submissionDetails?: SubmissionDetailsSettings;
  listing?: AppleStoreListing;
  screenshots?: AppleScreenshots;
  /** Tester emails per external TestFlight group name. */
  testers?: AppleBetaTesters;
  /** What to test and the groups that get the build on launch testflight submit. */
  testflight?: TestFlightSettings;
  /** In-app purchases per product ID, with localizations per locale and one base price. */
  inAppPurchases?: AppleInAppPurchases;
  subscriptionGroups?: AppleSubscriptionGroups;
  /** The app's base price; Apple sets equal prices in the other territories. */
  price?: ApplePrice;
  /** Territory codes such as USA where the app is on sale; off sale everywhere else. */
  countries?: string[];
  /** Vendor number for sales and finance reports, from App Store Connect Payments and Financial Reports. */
  vendorNumber?: string;
  /** Accessibility features the app supports per device family, such as IPHONE. */
  accessibility?: AppleAccessibility;
  /** Apple Pay merchant IDs and Wallet pass type IDs, each identifier with its description. */
  walletIds?: AppleWalletIds;
  /** EU alternative distribution: web distribution domains, the public key, and the marketplace catalog URL. */
  euDistribution?: AppleEuDistribution;
  /** In-app events by reference name, each with its badge, schedules, and event card text per locale. */
  appEvents?: AppleAppEvents;
  /** Custom product pages by name, each with its deep link, visibility, and promotional text per locale. */
  customProductPages?: AppleCustomProductPages;
  /** The default App Clip card: its action and subtitle per locale. */
  appClip?: AppleAppClip;
  /** Game Center achievements and leaderboards by vendor identifier, each with its text per locale. */
  gameCenter?: AppleGameCenter;
  /** Product page A/B tests by name, each with its traffic share and treatments. */
  experiments?: AppleExperiments;
}

export interface AndroidAppSettings {
  name: string;
  packageName: string;
  version: string;
  versionCode: number;
  track: string;
  projectPath: string;
  releaseNotes?: Record<string, string>;
  rolloutFraction?: number;
  listing?: PlayStoreListing;
  images?: PlayStoreImages;
  /** Path to the Data safety CSV exported from Play Console, from the top-level projectPath. */
  dataSafety?: string;
  /** Google Group emails per testing track; the full set for each track listed. */
  testers?: PlayTesters;
  /** One-time products per product ID, with listings per language and one price. */
  oneTimeProducts?: PlayOneTimeProducts;
  /** Subscriptions per product ID, with listings per language and auto-renewing base plans. */
  subscriptions?: PlaySubscriptions;
  /** Country codes such as US where the production track is available; checked, not set. */
  countries?: string[];
}

/**
 * Where upload takes the build number and version code, as in Expo's cli.appVersionSource.
 * remote: one above the highest number the store already has, and never below the settings.
 * local: exactly ios.buildNumber and android.versionCode.
 * @see https://docs.expo.dev/build-reference/app-versions/
 */
export type AppVersionSource = 'remote' | 'local';

export interface LaunchSettings {
  name: string;
  projectPath: string;
  /** remote when absent. */
  appVersionSource?: AppVersionSource;
  ios?: IosAppSettings;
  android?: AndroidAppSettings;
}

export function defineConfig(settings: LaunchSettings): LaunchSettings {
  return parseLaunchSettings(settings);
}

export async function loadLaunchSettings(settingsPath?: string): Promise<LaunchSettings> {
  const fullPath = resolve(process.cwd(), settingsPath ?? 'launch.config.ts');
  const loaded: unknown = await import(pathToFileURL(fullPath).href);
  const fields = requireFields(loaded, 'launch.config.ts module');
  const candidate = fields['default'];

  if (candidate == null) {
    throw new Error(`${fullPath} needs a default export with the launch settings.`);
  }

  return parseLaunchSettings(candidate);
}

export function parseLaunchSettings(candidate: unknown): LaunchSettings {
  const fields = requireFields(candidate, 'launch.config.ts');
  const name = requireString(fields, 'name', 'name');
  const projectPath = requireString(fields, 'projectPath', 'projectPath');
  const iosApp = parseIosAppSettings(fields['ios']);
  const androidApp = parseAndroidAppSettings(fields['android']);
  const hasNoApp = iosApp == null && androidApp == null;

  if (hasNoApp) {
    throw new Error('launch.config.ts needs an ios or android block.');
  }

  const settings: LaunchSettings = { name, projectPath };
  const appVersionSource = parseAppVersionSource(fields['appVersionSource']);

  if (appVersionSource != null) {
    settings.appVersionSource = appVersionSource;
  }

  if (iosApp != null) {
    settings.ios = iosApp;
  }

  if (androidApp != null) {
    settings.android = androidApp;
  }

  return settings;
}

function parseIosAppSettings(candidate: unknown): IosAppSettings | null {
  if (candidate == null) {
    return null;
  }

  const fields = requireFields(candidate, 'ios');
  const releaseType = parseReleaseType(fields['releaseType']);
  const iosApp: IosAppSettings = {
    name: requireString(fields, 'name', 'ios.name'),
    bundleId: requireString(fields, 'bundleId', 'ios.bundleId'),
    version: requireString(fields, 'version', 'ios.version'),
    buildNumber: requireWholeNumber(fields['buildNumber'], 'ios.buildNumber'),
    scheme: requireString(fields, 'scheme', 'ios.scheme'),
    projectPath: requireString(fields, 'projectPath', 'ios.projectPath'),
  };

  if (releaseType != null) {
    iosApp.releaseType = releaseType;
  }

  const submissionDetails = parseSubmissionDetails(fields['submissionDetails']);

  if (submissionDetails != null) {
    iosApp.submissionDetails = submissionDetails;
  }

  const storeListing = parseAppleStoreListing(fields['listing']);

  if (storeListing != null) {
    iosApp.listing = storeListing;
  }

  const screenshots = parseAppleScreenshots(fields['screenshots']);

  if (screenshots != null) {
    iosApp.screenshots = screenshots;
  }

  const betaTesters = parseAppleBetaTesters(fields['testers']);

  if (betaTesters != null) {
    iosApp.testers = betaTesters;
  }

  const testflightSettings = parseTestFlightSettings(fields['testflight']);

  if (testflightSettings != null) {
    iosApp.testflight = testflightSettings;
  }

  const inAppPurchases = parseAppleInAppPurchases(fields['inAppPurchases']);

  if (inAppPurchases != null) {
    iosApp.inAppPurchases = inAppPurchases;
  }

  const subscriptionGroups = parseAppleSubscriptionGroups(fields['subscriptionGroups']);

  if (subscriptionGroups != null) {
    iosApp.subscriptionGroups = subscriptionGroups;
  }

  const appPrice = parseAppleAppPrice(fields['price']);

  if (appPrice != null) {
    iosApp.price = appPrice;
  }

  const appleCountries = parseAppleCountries(fields['countries']);

  if (appleCountries != null) {
    iosApp.countries = appleCountries;
  }

  if (fields['vendorNumber'] != null) {
    iosApp.vendorNumber = requireString(fields, 'vendorNumber', 'ios.vendorNumber');
  }

  const appleAccessibility = parseAppleAccessibility(fields['accessibility']);

  if (appleAccessibility != null) {
    iosApp.accessibility = appleAccessibility;
  }

  const appleWalletIds = parseAppleWalletIds(fields['walletIds']);

  if (appleWalletIds != null) {
    iosApp.walletIds = appleWalletIds;
  }

  const appleEuDistribution = parseAppleEuDistribution(fields['euDistribution']);

  if (appleEuDistribution != null) {
    iosApp.euDistribution = appleEuDistribution;
  }

  const appleAppEvents = parseAppleAppEvents(fields['appEvents']);

  if (appleAppEvents != null) {
    iosApp.appEvents = appleAppEvents;
  }

  const appleCustomProductPages = parseAppleCustomProductPages(fields['customProductPages']);

  if (appleCustomProductPages != null) {
    iosApp.customProductPages = appleCustomProductPages;
  }

  const appleAppClip = parseAppleAppClip(fields['appClip']);

  if (appleAppClip != null) {
    iosApp.appClip = appleAppClip;
  }

  const appleGameCenter = parseAppleGameCenter(fields['gameCenter']);

  if (appleGameCenter != null) {
    iosApp.gameCenter = appleGameCenter;
  }

  const appleExperiments = parseAppleExperiments(fields['experiments']);

  if (appleExperiments != null) {
    iosApp.experiments = appleExperiments;
  }

  return iosApp;
}

function parseAndroidAppSettings(candidate: unknown): AndroidAppSettings | null {
  if (candidate == null) {
    return null;
  }

  const fields = requireFields(candidate, 'android');
  const releaseNotes = parseReleaseNotes(fields['releaseNotes']);
  const rolloutFraction = parseRolloutFraction(fields['rolloutFraction']);
  const androidApp: AndroidAppSettings = {
    name: requireString(fields, 'name', 'android.name'),
    packageName: requireString(fields, 'packageName', 'android.packageName'),
    version: requireString(fields, 'version', 'android.version'),
    versionCode: requireWholeNumber(fields['versionCode'], 'android.versionCode'),
    track: requireString(fields, 'track', 'android.track'),
    projectPath: requireString(fields, 'projectPath', 'android.projectPath'),
  };

  if (releaseNotes != null) {
    androidApp.releaseNotes = releaseNotes;
  }

  if (rolloutFraction != null) {
    androidApp.rolloutFraction = rolloutFraction;
  }

  const storeListing = parsePlayStoreListing(fields['listing']);

  if (storeListing != null) {
    androidApp.listing = storeListing;
  }

  const storeImages = parsePlayStoreImages(fields['images']);

  if (storeImages != null) {
    androidApp.images = storeImages;
  }

  if (fields['dataSafety'] != null) {
    androidApp.dataSafety = requireString(fields, 'dataSafety', 'android.dataSafety');
  }

  const playTesters = parsePlayTesters(fields['testers']);

  if (playTesters != null) {
    androidApp.testers = playTesters;
  }

  const oneTimeProducts = parsePlayOneTimeProducts(fields['oneTimeProducts']);

  if (oneTimeProducts != null) {
    androidApp.oneTimeProducts = oneTimeProducts;
  }

  const subscriptions = parsePlaySubscriptions(fields['subscriptions']);

  if (subscriptions != null) {
    androidApp.subscriptions = subscriptions;
  }

  const playCountries = parsePlayCountries(fields['countries']);

  if (playCountries != null) {
    androidApp.countries = playCountries;
  }

  return androidApp;
}

function parseReleaseType(candidate: unknown): AppReleaseType | null {
  switch (candidate) {
    case undefined:
    case null:
      return null;
    case 'manual':
    case 'afterApproval':
      return candidate;
    default:
      throw new Error('ios.releaseType must be manual or afterApproval.');
  }
}

function parseAppVersionSource(candidate: unknown): AppVersionSource | null {
  switch (candidate) {
    case undefined:
    case null:
      return null;
    case 'remote':
    case 'local':
      return candidate;
    default:
      throw new Error('appVersionSource must be remote or local.');
  }
}

/** True when upload takes the numbers exactly from the settings. */
export function isLocalAppVersionSource(settings: LaunchSettings): boolean {
  return settings.appVersionSource == 'local';
}

export function requireIosApp(settings: LaunchSettings): IosAppSettings {
  const iosApp = settings.ios;

  if (iosApp == null) {
    throw new Error('launch.config.ts has no ios block.');
  }

  return iosApp;
}

export function requireAndroidApp(settings: LaunchSettings): AndroidAppSettings {
  const androidApp = settings.android;

  if (androidApp == null) {
    throw new Error('launch.config.ts has no android block.');
  }

  return androidApp;
}

function parseReleaseNotes(candidate: unknown): Record<string, string> | null {
  if (candidate == null) {
    return null;
  }

  const fields = requireFields(candidate, 'android.releaseNotes');
  const cleaned: Record<string, string> = {};

  for (const [locale, note] of Object.entries(fields)) {
    const isReleaseNoteString = typeof note == 'string' && note.length > 0;

    if (!isReleaseNoteString) {
      throw new Error(`android.releaseNotes.${locale} must be text.`);
    }

    cleaned[locale] = note;
  }

  return cleaned;
}

function parseRolloutFraction(candidate: unknown): number | null {
  if (candidate == null) {
    return null;
  }

  const isFractionBetweenZeroAndOne =
    typeof candidate == 'number' && candidate > 0 && candidate < 1;

  if (!isFractionBetweenZeroAndOne) {
    throw new Error('android.rolloutFraction must be a number between 0 and 1.');
  }

  return candidate;
}

function requireWholeNumber(candidate: unknown, fieldName: string): number {
  const isWholeNumberAboveZero =
    typeof candidate == 'number' && Number.isInteger(candidate) && candidate >= 1;

  if (!isWholeNumberAboveZero) {
    throw new Error(`${fieldName} must be a whole number above zero.`);
  }

  return candidate;
}

const IOS_SETTINGS_IN_FILE_ORDER = [
  'name',
  'bundleId',
  'version',
  'buildNumber',
  'scheme',
  'projectPath',
  'releaseType',
  'submissionDetails',
  'listing',
  'screenshots',
  'testers',
  'inAppPurchases',
  'subscriptionGroups',
  'price',
  'countries',
  'accessibility',
  'walletIds',
  'euDistribution',
  'appEvents',
  'customProductPages',
  'appClip',
  'gameCenter',
  'experiments',
  'testflight',
  'vendorNumber',
] as const satisfies readonly (keyof IosAppSettings)[];

const ANDROID_SETTINGS_IN_FILE_ORDER = [
  'name',
  'packageName',
  'version',
  'versionCode',
  'track',
  'projectPath',
  'releaseNotes',
  'rolloutFraction',
  'listing',
  'images',
  'dataSafety',
  'testers',
  'oneTimeProducts',
  'subscriptions',
  'countries',
] as const satisfies readonly (keyof AndroidAppSettings)[];

export function createLaunchSettingsFileCode(settings: LaunchSettings): string {
  const lines: string[] = [
    "import type { LaunchSettings } from 'launch-store';",
    '',
    'export default {',
    `  name: ${JSON.stringify(settings.name)},`,
    `  projectPath: ${JSON.stringify(settings.projectPath)},`,
  ];
  const { appVersionSource, ios: iosApp, android: androidApp } = settings;

  if (appVersionSource != null) {
    lines.push(`  appVersionSource: ${JSON.stringify(appVersionSource)},`);
  }

  if (iosApp != null) {
    lines.push('  ios: {');

    for (const settingName of IOS_SETTINGS_IN_FILE_ORDER) {
      const setting = iosApp[settingName];

      if (setting != null) {
        lines.push(`    ${settingName}: ${JSON.stringify(setting)},`);
      }
    }

    lines.push('  },');
  }

  if (androidApp != null) {
    lines.push('  android: {');

    for (const settingName of ANDROID_SETTINGS_IN_FILE_ORDER) {
      const setting = androidApp[settingName];

      if (setting != null) {
        lines.push(`    ${settingName}: ${JSON.stringify(setting)},`);
      }
    }

    lines.push('  },');
  }

  lines.push('} satisfies LaunchSettings;', '');

  return lines.join('\n');
}
