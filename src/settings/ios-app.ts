import {
  parseSubmissionDetails,
  type SubmissionDetailsSettings,
} from '#src/apple/submission-details/settings';
import { parseAppleScreenshots, type AppleScreenshots } from '#src/apple/app-screenshots/settings';
import { parseAppleBetaTesters, type AppleBetaTesters } from '#src/apple/testflight/testers';
import { parseTestFlightSettings, type TestFlightSettings } from '#src/apple/testflight/submit';
import {
  parseAppleInAppPurchases,
  type AppleInAppPurchases,
} from '#src/apple/in-app-purchases/settings';
import { parseAppleAppPrice, type ApplePrice } from '#src/apple/prices';
import { parseAppleCountries } from '#src/apple/app-availability';
import {
  parseAppleAccessibility,
  type AppleAccessibility,
} from '#src/apple/accessibility-declarations';
import { parseAppleWalletIds, type AppleWalletIds } from '#src/apple/wallet-ids';
import { parseAppleEuDistribution, type AppleEuDistribution } from '#src/apple/eu-distribution';
import { parseAppleAppEvents, type AppleAppEvents } from '#src/apple/app-events/settings';
import {
  parseAppleCustomProductPages,
  type AppleCustomProductPages,
} from '#src/apple/custom-product-pages/settings';
import { parseAppleAppClip, type AppleAppClip } from '#src/apple/app-clips/settings';
import { parseAppleGameCenter, type AppleGameCenter } from '#src/apple/game-center/settings';
import {
  parseAppleExperiments,
  type AppleExperiments,
} from '#src/apple/version-experiments/settings';
import {
  parseAppleSubscriptionGroups,
  type AppleSubscriptionGroups,
} from '#src/apple/subscriptions/settings';
import { parseAppleStoreListing, type AppleStoreListing } from '#src/apple/store-listing/settings';
import { requireKnownFields, requireString } from '#src/unknown-fields';
import { requireWholeNumber } from '#src/unknown-fields';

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

/** Every setting ios may have, in the order launch writes them to the settings file. */
export const IOS_SETTING_NAMES = [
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

export function parseIosAppSettings(candidate: unknown): IosAppSettings | null {
  if (candidate == null) {
    return null;
  }

  const fields = requireKnownFields(candidate, IOS_SETTING_NAMES, 'ios');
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
