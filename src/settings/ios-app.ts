import {
  parseSubmissionDetails,
  type SubmissionDetailsSettings,
} from '#src/apple/submission-details/settings';
import { parseAppleScreenshots, type AppleScreenshots } from '#src/apple/app-screenshots/settings';
import { parseAppleBetaTesters, type AppleBetaTesters } from '#src/apple/beta-testers';
import { parseTestFlightSettings, type TestFlightSettings } from '#src/apple/testflight';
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
  releaseType?: AppReleaseType | undefined;
  submissionDetails?: SubmissionDetailsSettings | undefined;
  listing?: AppleStoreListing | undefined;
  screenshots?: AppleScreenshots | undefined;
  /** Tester emails per external TestFlight group name. */
  testers?: AppleBetaTesters | undefined;
  /** What to test and the groups that get the build on launch testflight submit. */
  testflight?: TestFlightSettings | undefined;
  /** In-app purchases per product ID, with localizations per locale and one base price. */
  inAppPurchases?: AppleInAppPurchases | undefined;
  subscriptionGroups?: AppleSubscriptionGroups | undefined;
  /** The app's base price; Apple sets equal prices in the other territories. */
  price?: ApplePrice | undefined;
  /** Territory codes such as USA where the app is on sale; off sale everywhere else. */
  countries?: string[] | undefined;
  /** Vendor number for sales and finance reports, from App Store Connect Payments and Financial Reports. */
  vendorNumber?: string | undefined;
  /** Accessibility features the app supports per device family, such as IPHONE. */
  accessibility?: AppleAccessibility | undefined;
  /** Apple Pay merchant IDs and Wallet pass type IDs, each identifier with its description. */
  walletIds?: AppleWalletIds | undefined;
  /** EU alternative distribution: web distribution domains, the public key, and the marketplace catalog URL. */
  euDistribution?: AppleEuDistribution | undefined;
  /** In-app events by reference name, each with its badge, schedules, and event card text per locale. */
  appEvents?: AppleAppEvents | undefined;
  /** Custom product pages by name, each with its deep link, visibility, and promotional text per locale. */
  customProductPages?: AppleCustomProductPages | undefined;
  /** The default App Clip card: its action and subtitle per locale. */
  appClip?: AppleAppClip | undefined;
  /** Game Center achievements and leaderboards by vendor identifier, each with its text per locale. */
  gameCenter?: AppleGameCenter | undefined;
  /** Product page A/B tests by name, each with its traffic share and treatments. */
  experiments?: AppleExperiments | undefined;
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

  return {
    name: requireString(fields, 'name', 'ios.name'),
    bundleId: requireString(fields, 'bundleId', 'ios.bundleId'),
    version: requireString(fields, 'version', 'ios.version'),
    buildNumber: requireWholeNumber(fields['buildNumber'], 'ios.buildNumber'),
    scheme: requireString(fields, 'scheme', 'ios.scheme'),
    projectPath: requireString(fields, 'projectPath', 'ios.projectPath'),
    releaseType: parseReleaseType(fields['releaseType']),
    submissionDetails: parseSubmissionDetails(fields['submissionDetails']) ?? undefined,
    listing: parseAppleStoreListing(fields['listing']) ?? undefined,
    screenshots: parseAppleScreenshots(fields['screenshots']) ?? undefined,
    testers: parseAppleBetaTesters(fields['testers']) ?? undefined,
    testflight: parseTestFlightSettings(fields['testflight']) ?? undefined,
    inAppPurchases: parseAppleInAppPurchases(fields['inAppPurchases']) ?? undefined,
    subscriptionGroups: parseAppleSubscriptionGroups(fields['subscriptionGroups']) ?? undefined,
    price: parseAppleAppPrice(fields['price']) ?? undefined,
    countries: parseAppleCountries(fields['countries']) ?? undefined,
    vendorNumber: parseVendorNumber(fields),
    accessibility: parseAppleAccessibility(fields['accessibility']) ?? undefined,
    walletIds: parseAppleWalletIds(fields['walletIds']) ?? undefined,
    euDistribution: parseAppleEuDistribution(fields['euDistribution']) ?? undefined,
    appEvents: parseAppleAppEvents(fields['appEvents']) ?? undefined,
    customProductPages: parseAppleCustomProductPages(fields['customProductPages']) ?? undefined,
    appClip: parseAppleAppClip(fields['appClip']) ?? undefined,
    gameCenter: parseAppleGameCenter(fields['gameCenter']) ?? undefined,
    experiments: parseAppleExperiments(fields['experiments']) ?? undefined,
  };
}

function parseVendorNumber(fields: Record<string, unknown>): string | undefined {
  if (fields['vendorNumber'] == null) {
    return undefined;
  }

  return requireString(fields, 'vendorNumber', 'ios.vendorNumber');
}

function parseReleaseType(candidate: unknown): AppReleaseType | undefined {
  switch (candidate) {
    case undefined:
    case null:
      return undefined;
    case 'manual':
    case 'afterApproval':
      return candidate;
    default:
      throw new Error('ios.releaseType must be manual or afterApproval.');
  }
}
