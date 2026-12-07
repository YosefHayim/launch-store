// The build number and version code an upload stamps, as in Expo's appVersionSource:
// remote asks the stores for the highest number and adds one; local takes the settings.
// @see https://docs.expo.dev/build-reference/app-versions/

import {
  createAppleClient,
  pickAttribute,
  pickResources,
  type AppleCredentials,
  type AppleReleaseClient,
} from '#src/apple/client';
import {
  createPlayClient,
  findHighestPlayVersionCode,
  type PlayEditClient,
} from '#src/google-play/play-releases';
import { loadGoogleCredentials } from '#src/keychain';
import {
  isLocalAppVersionSource,
  type AndroidAppSettings,
  type IosAppSettings,
  type LaunchSettings,
} from '#src/settings/launch-settings';

// Play rejects a version code above this.
// @see https://developer.android.com/studio/publish/versioning
const HIGHEST_PLAY_VERSION_CODE = 2_100_000_000;
// The newest uploads hold the highest build number, so one page of them is enough.
const NEWEST_BUILDS_TO_READ = 200;

/** null for a platform the settings do not have. */
export interface NextBuildNumbers {
  ios: number | null;
  android: number | null;
}

/** A processed build in App Store Connect and how to name it to a person. */
export interface UploadedBuild {
  id: string;
  /** Version and build number, as in 1.2.0 (build 14). */
  label: string;
}

export interface NextBuildNumberDependencies {
  appleCredentials?: AppleCredentials;
  appleFetch?: typeof fetch;
  loadServiceAccountKey?: (packageName: string) => Promise<string>;
  createPlayEditClient?: (serviceAccountKey: string) => PlayEditClient;
}

/** The next numbers for both stores, read-only, for launch plan. */
export async function listNextBuildNumbers(
  settings: LaunchSettings,
  dependencies: NextBuildNumberDependencies = {},
): Promise<NextBuildNumbers> {
  let ios: number | null = null;
  let android: number | null = null;
  const iosApp = settings.ios;
  const hasIosApp = iosApp != null;

  if (hasIosApp) {
    const client = await createAppleClient(dependencies.appleCredentials, dependencies.appleFetch);
    const appleApp = await client.findApp(iosApp.bundleId);

    ios = await findNextIosBuildNumber(client, appleApp.id, iosApp, settings);
  }

  const androidApp = settings.android;
  const hasAndroidApp = androidApp != null;

  if (hasAndroidApp) {
    const loadServiceAccountKey = dependencies.loadServiceAccountKey ?? loadGoogleCredentials;
    const serviceAccountKey = await loadServiceAccountKey(androidApp.packageName);
    const createPlayEditClient = dependencies.createPlayEditClient ?? createPlayClient;

    android = await findNextPlayVersionCode(
      createPlayEditClient(serviceAccountKey),
      androidApp,
      settings,
    );
  }

  return { ios, android };
}

/**
 * One above the highest build number App Store Connect has for the app, and never below
 * ios.buildNumber. Local mode returns ios.buildNumber.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-builds
 */
export async function findNextIosBuildNumber(
  client: AppleReleaseClient,
  appId: string,
  iosApp: IosAppSettings,
  settings: LaunchSettings,
): Promise<number> {
  const isLocalSource = isLocalAppVersionSource(settings);

  if (isLocalSource) {
    return iosApp.buildNumber;
  }

  const builds = await client.request(
    'GET',
    `/builds?filter[app]=${appId}&sort=-uploadedDate&limit=${String(NEWEST_BUILDS_TO_READ)}&fields[builds]=version`,
  );
  const buildNumbers = pickResources(builds).flatMap(function listWholeBuildNumber(build) {
    // A build number such as 12.1 counts by its first part.
    const buildNumber = Number.parseInt(String(build.attributes?.['version']), 10);
    const isWholeNumber = Number.isInteger(buildNumber);

    if (isWholeNumber) {
      return [buildNumber];
    }

    return [];
  });

  const hasNoBuilds = buildNumbers.length == 0;

  if (hasNoBuilds) {
    return iosApp.buildNumber;
  }

  return Math.max(iosApp.buildNumber, Math.max(...buildNumbers) + 1);
}

/**
 * One above the highest version code Play has for the app, and never below
 * android.versionCode. Local mode returns android.versionCode.
 * @see https://developer.android.com/studio/publish/versioning
 */
export async function findNextPlayVersionCode(
  client: PlayEditClient,
  androidApp: AndroidAppSettings,
  settings: LaunchSettings,
): Promise<number> {
  let versionCode = androidApp.versionCode;
  const isLocalSource = isLocalAppVersionSource(settings);

  if (!isLocalSource) {
    const highestVersionCode = await findHighestPlayVersionCode(client, androidApp.packageName);
    const hasUploadedVersionCode = highestVersionCode != null;

    if (hasUploadedVersionCode) {
      versionCode = Math.max(versionCode, highestVersionCode + 1);
    }
  }

  const isAboveHighestVersionCode = versionCode > HIGHEST_PLAY_VERSION_CODE;

  if (isAboveHighestVersionCode) {
    throw new Error(
      `Version code ${String(versionCode)} is above ${String(HIGHEST_PLAY_VERSION_CODE)}, the highest Play accepts.`,
    );
  }

  return versionCode;
}

/**
 * The processed build that submit and testflight send on: the exact ios.buildNumber in local
 * mode, and the newest processed build of the version in remote mode.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-builds
 */
export async function requireUploadedBuild(
  client: AppleReleaseClient,
  appId: string,
  iosApp: IosAppSettings,
  settings: LaunchSettings,
): Promise<UploadedBuild> {
  let wantedBuildNumber: number | null = null;
  let wantedBuild = `for version ${iosApp.version}`;
  const isLocalSource = isLocalAppVersionSource(settings);

  if (isLocalSource) {
    wantedBuildNumber = iosApp.buildNumber;
    wantedBuild = `${iosApp.version} (build ${String(iosApp.buildNumber)})`;
  }

  // findBuild returns only builds App Store Connect finished processing.
  const build = await client.findBuild(appId, iosApp.version, wantedBuildNumber);
  const hasNoBuild = build == null;

  if (hasNoBuild) {
    throw new Error(
      `No processed build ${wantedBuild} in App Store Connect. Run launch upload --platform ios first.`,
    );
  }

  const buildNumber = pickAttribute(build, 'version');
  const hasNoBuildNumber = buildNumber == null;

  if (hasNoBuildNumber) {
    throw new Error(`App Store Connect returned build ${build.id} with no build number.`);
  }

  return { id: build.id, label: `${iosApp.version} (build ${buildNumber})` };
}
