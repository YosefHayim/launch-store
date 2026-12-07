// Reads a fastlane setup (Appfile, Fastfile, Matchfile, Supplyfile, Deliverfile, and the
// metadata folders) into Launch settings and notes. It keeps names, paths, and listing copy only:
// passwords, .env values, the match git_url, and review_information are never kept.
// @see https://docs.fastlane.tools/advanced/Appfile/
// @see https://docs.fastlane.tools/actions/deliver/
// @see https://docs.fastlane.tools/actions/supply/
// @see https://docs.fastlane.tools/actions/match/
// @see https://github.com/fastlane/fastlane/blob/master/deliver/lib/deliver/upload_metadata.rb
// @see https://github.com/fastlane/fastlane/blob/master/supply/lib/supply.rb

import { readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

import type {
  AppInfoListingField,
  AppleLocaleListing,
  AppleStoreListing,
  AppInfoListing,
  AppStoreVersionListing,
  VersionListingField,
} from '#src/apple/store-listing';
import { safeName } from '#src/cli/init';
import type {
  PlayListing,
  PlayListingField,
  PlayStoreListing,
} from '#src/google-play/play-store-listing';
import {
  listFolderNames,
  loadOptionalFile,
  type MigratedSetup,
  type MigrationNote,
  type MigrationNoteLevel,
} from '#src/migrate/migrated-setup';
import type {
  AndroidAppSettings,
  IosAppSettings,
  LaunchSettings,
} from '#src/settings/launch-settings';

interface ListingFile<FieldName extends string> {
  fileName: string;
  field: FieldName;
}

const APP_INFO_LISTING_FILES: ListingFile<AppInfoListingField>[] = [
  { fileName: 'name.txt', field: 'name' },
  { fileName: 'subtitle.txt', field: 'subtitle' },
  { fileName: 'privacy_url.txt', field: 'privacyPolicyUrl' },
];

const VERSION_LISTING_FILES: ListingFile<VersionListingField>[] = [
  { fileName: 'description.txt', field: 'description' },
  { fileName: 'keywords.txt', field: 'keywords' },
  { fileName: 'release_notes.txt', field: 'whatsNew' },
  { fileName: 'support_url.txt', field: 'supportUrl' },
  { fileName: 'marketing_url.txt', field: 'marketingUrl' },
  { fileName: 'promotional_text.txt', field: 'promotionalText' },
];

const PLAY_LISTING_FILES: ListingFile<PlayListingField>[] = [
  { fileName: 'title.txt', field: 'title' },
  { fileName: 'short_description.txt', field: 'shortDescription' },
  { fileName: 'full_description.txt', field: 'fullDescription' },
  { fileName: 'video.txt', field: 'video' },
];

/** fastlane actions that a Launch command replaces, or that still need a person. */
interface LaneActionGroup {
  actionNames: string[];
  level: MigrationNoteLevel;
  launchStep: string;
}

const LANE_ACTION_GROUPS: LaneActionGroup[] = [
  {
    actionNames: ['build_app', 'build_ios_app', 'gym'],
    level: 'mapped',
    launchStep: 'launch upload builds and uploads the iOS app',
  },
  {
    actionNames: ['gradle', 'build_android_app'],
    level: 'mapped',
    launchStep: 'launch upload --platform android builds and uploads the Android app',
  },
  {
    actionNames: ['upload_to_testflight', 'pilot'],
    level: 'mapped',
    launchStep:
      'launch upload uploads to TestFlight, and launch testflight submit sends it to beta review',
  },
  {
    actionNames: ['upload_to_app_store', 'deliver', 'appstore'],
    level: 'mapped',
    launchStep: 'launch sync updates the listing, and launch submit sends the build to review',
  },
  {
    actionNames: ['upload_to_play_store', 'supply'],
    level: 'mapped',
    launchStep: 'launch upload --platform android uploads the build, and launch submit promotes it',
  },
  {
    actionNames: [
      'match',
      'sync_code_signing',
      'cert',
      'get_certificates',
      'sigh',
      'get_provisioning_profile',
    ],
    level: 'manual',
    launchStep:
      'make signing files with launch credentials certificates create and launch credentials profiles create',
  },
  {
    actionNames: [
      'capture_screenshots',
      'capture_ios_screenshots',
      'snapshot',
      'capture_android_screenshots',
      'screengrab',
      'frame_screenshots',
      'frameit',
    ],
    level: 'manual',
    launchStep:
      'Launch uploads the screenshots listed in ios.screenshots but does not take them; keep this lane to make the images',
  },
  {
    actionNames: ['increment_build_number', 'increment_version_code'],
    level: 'mapped',
    launchStep:
      'launch upload takes the next build number and version code from App Store Connect and Play',
  },
  {
    actionNames: ['increment_version_number'],
    level: 'manual',
    launchStep:
      'Launch does not raise the version; write ios.version and android.version in launch.config.ts',
  },
];

interface FastlaneLane {
  name: string;
  platform: string | null;
  laneCode: string;
}

export async function loadFastlaneSetup(projectFolder: string): Promise<MigratedSetup> {
  const [appfile, fastfile, matchfile, supplyfile, deliverfile] = await Promise.all([
    loadFastlaneFile(projectFolder, 'Appfile'),
    loadFastlaneFile(projectFolder, 'Fastfile'),
    loadFastlaneFile(projectFolder, 'Matchfile'),
    loadFastlaneFile(projectFolder, 'Supplyfile'),
    loadFastlaneFile(projectFolder, 'Deliverfile'),
  ]);
  const hasNoFastlaneFile =
    appfile == null &&
    fastfile == null &&
    matchfile == null &&
    supplyfile == null &&
    deliverfile == null;

  if (hasNoFastlaneFile) {
    throw new Error(
      `No Appfile, Fastfile, Matchfile, Supplyfile, or Deliverfile in ${projectFolder} or its fastlane folder. Run launch migrate fastlane from the app folder.`,
    );
  }

  const fastlaneFolder = join(projectFolder, 'fastlane');
  const metadataFolder = join(fastlaneFolder, 'metadata');
  const [appleListing, playListing, metadataNames, environmentNotes] = await Promise.all([
    loadAppleListing(metadataFolder),
    loadPlayListing(join(metadataFolder, 'android')),
    listFolderNames(metadataFolder),
    listEnvironmentFileNotes(fastlaneFolder),
  ]);
  const notes: MigrationNote[] = [
    ...listAccountNotes(appfile, supplyfile),
    ...listCodeSigningNotes(matchfile),
    ...listLaneNotes(fastfile),
    ...environmentNotes,
  ];

  const hasReviewInformation = metadataNames.includes('review_information');

  if (hasReviewInformation) {
    notes.push({
      level: 'skipped',
      message:
        'fastlane/metadata/review_information (demo account and review contact) was not copied. Enter it in App Store Connect.',
    });
  }

  const hasUnusedDeliverfile = deliverfile != null && appleListing == null;

  if (hasUnusedDeliverfile) {
    notes.push({
      level: 'manual',
      message:
        'Deliverfile found but no fastlane/metadata listing. Copy the App Store listing into ios.listing, or run launch adopt to pull it from the store.',
    });
  }

  const settings = createFastlaneLaunchSettings({
    projectFolder,
    bundleId: pickRubyString(appfile, 'app_identifier'),
    packageName:
      pickRubyString(appfile, 'package_name') ?? pickRubyString(supplyfile, 'package_name'),
    scheme: pickFastfileScheme(fastfile),
    playTrack: pickRubyString(supplyfile, 'track'),
  });

  const iosApp = settings.ios;
  const canCopyAppleListing = iosApp != null && appleListing != null;

  if (canCopyAppleListing) {
    iosApp.listing = appleListing;
    notes.push({
      level: 'mapped',
      message: `App Store listing for ${Object.keys(appleListing).join(', ')} copied to ios.listing.`,
    });
  }

  const androidApp = settings.android;
  const canCopyPlayListing = androidApp != null && playListing != null;

  if (canCopyPlayListing) {
    androidApp.listing = playListing;
    notes.push({
      level: 'mapped',
      message: `Play listing for ${Object.keys(playListing).join(', ')} copied to android.listing.`,
    });
  }

  notes.push({
    level: 'manual',
    message:
      'fastlane reads version and build numbers from the Xcode and Gradle projects. Check ios.version and android.version in launch.config.ts; launch upload takes the next build number and version code from the stores.',
  });

  return { settings, notes };
}

/** A fastlane file from the fastlane folder, or from the project folder when it is not there. */
async function loadFastlaneFile(projectFolder: string, fileName: string): Promise<string | null> {
  const fastlaneFolderFile = await loadOptionalFile(join(projectFolder, 'fastlane', fileName));
  const isInFastlaneFolder = fastlaneFolderFile != null;

  if (isInFastlaneFolder) {
    return fastlaneFolderFile;
  }

  return loadOptionalFile(join(projectFolder, fileName));
}

/** The quoted string a Ruby setting line sets, or null when the line is missing or not a plain string. */
function pickRubyString(rubyCode: string | null, settingName: string): string | null {
  const hasNoRubyCode = rubyCode == null;

  if (hasNoRubyCode) {
    return null;
  }

  // A setting line such as app_identifier("com.example.app") or track 'beta'; captures the quoted string.
  const settingPattern = new RegExp(`^\\s*${settingName}\\s*\\(?\\s*["']([^"']*)["']`, 'm');
  const settingString = settingPattern.exec(rubyCode)?.[1]?.trim();
  const hasSettingString = settingString != null && settingString.length > 0;

  if (!hasSettingString) {
    return null;
  }

  return settingString;
}

function pickFastfileScheme(fastfile: string | null): string | null {
  const hasNoFastfile = fastfile == null;

  if (hasNoFastfile) {
    return null;
  }

  // A build option such as scheme: "MyApp"; captures the scheme name.
  const schemePattern = /\bscheme\s*:\s*["']([^"']+)["']/;

  return schemePattern.exec(fastfile)?.[1] ?? null;
}

function listAccountNotes(appfile: string | null, supplyfile: string | null): MigrationNote[] {
  const notes: MigrationNote[] = [];
  const hasAppleAccount =
    pickRubyString(appfile, 'apple_id') != null ||
    pickRubyString(appfile, 'team_id') != null ||
    pickRubyString(appfile, 'itc_team_id') != null;

  if (hasAppleAccount) {
    notes.push({
      level: 'manual',
      message:
        'Appfile signs in with an Apple account and team. Launch uses an App Store Connect API key instead; save it with launch init.',
    });
  }

  const playKeyPath =
    pickRubyString(supplyfile, 'json_key') ??
    pickRubyString(supplyfile, 'json_key_file') ??
    pickRubyString(appfile, 'json_key_file');
  const hasPlayKeyPath = playKeyPath != null;

  if (hasPlayKeyPath) {
    notes.push({
      level: 'manual',
      message: `fastlane reads the Play service account key ${playKeyPath}. Save that key in the macOS keychain with launch init; the file was not copied.`,
    });
  }

  return notes;
}

// The Matchfile git_url can hold an access token, so only the type and storage mode are read.
function listCodeSigningNotes(matchfile: string | null): MigrationNote[] {
  const hasNoMatchfile = matchfile == null;

  if (hasNoMatchfile) {
    return [];
  }

  const signingType = pickRubyString(matchfile, 'type') ?? 'appstore';
  const storageMode = pickRubyString(matchfile, 'storage_mode') ?? 'git';

  return [
    {
      level: 'manual',
      message: `Matchfile keeps ${signingType} signing in ${storageMode} storage. Launch makes certificates and profiles with launch credentials; the match storage URL was not copied.`,
    },
  ];
}

function listLaneNotes(fastfile: string | null): MigrationNote[] {
  const hasNoFastfile = fastfile == null;

  if (hasNoFastfile) {
    return [];
  }

  const notes: MigrationNote[] = [];
  const customLaneNames: string[] = [];

  for (const lane of listFastlaneLanes(fastfile)) {
    const laneName = pickLaneName(lane);
    let hasKnownAction = false;

    for (const actionGroup of LANE_ACTION_GROUPS) {
      const filteringCalledActionNames = actionGroup.actionNames.filter(
        function isCalledInLane(actionName) {
          // The action name as a whole word, so gym does not hit gymnastics.
          const actionPattern = new RegExp(`\\b${actionName}\\b`);

          return actionPattern.test(lane.laneCode);
        },
      );
      const isGroupCalled = filteringCalledActionNames.length > 0;

      if (isGroupCalled) {
        hasKnownAction = true;
        notes.push({
          level: actionGroup.level,
          message: `Lane ${laneName} runs ${filteringCalledActionNames.join(', ')}: ${actionGroup.launchStep}.`,
        });
      }
    }

    if (!hasKnownAction) {
      customLaneNames.push(laneName);
    }
  }

  const hasCustomLanes = customLaneNames.length > 0;

  if (hasCustomLanes) {
    notes.push({
      level: 'manual',
      message: `Lanes ${customLaneNames.join(', ')} run steps Launch does not know. Keep them in fastlane or move them to a script.`,
    });
  }

  return notes;
}

function pickLaneName(lane: FastlaneLane): string {
  const hasPlatform = lane.platform != null;

  if (hasPlatform) {
    return `${lane.platform} ${lane.name}`;
  }

  return lane.name;
}

/** Each lane with the code from its opening line to the next lane, and the platform block it sits in. */
function listFastlaneLanes(fastfile: string): FastlaneLane[] {
  // A platform block opening such as platform :ios do; captures the platform name.
  const platformPattern = /^[ \t]*platform\s+:([A-Za-z_]\w*)\s+do\b/gm;
  // A lane opening such as lane :beta do or private_lane :build do; captures the lane name.
  const lanePattern = /^[ \t]*(?:private_)?lane\s+:([A-Za-z_]\w*)\s+do\b/gm;
  const platformOpenings = Array.from(fastfile.matchAll(platformPattern));
  const laneOpenings = Array.from(fastfile.matchAll(lanePattern));

  return laneOpenings.map(function createFastlaneLane(laneOpening, laneIndex) {
    const nextLaneOpening = laneOpenings[laneIndex + 1];
    const laneCode = fastfile.slice(laneOpening.index, nextLaneOpening?.index);
    const platformOpening = platformOpenings.findLast(function isBeforeLane(opening) {
      return opening.index < laneOpening.index;
    });

    return {
      name: laneOpening[1] ?? 'unnamed',
      platform: platformOpening?.[1] ?? null,
      laneCode,
    };
  });
}

// .env files hold secrets; only the key names are read.
async function listEnvironmentFileNotes(fastlaneFolder: string): Promise<MigrationNote[]> {
  const folderNames = await listFolderNames(fastlaneFolder);
  const filteringEnvironmentFileNames = folderNames.filter(function isEnvironmentFile(fileName) {
    const isTemplate = fileName == '.env.example' || fileName == '.env.sample';

    return fileName.startsWith('.env') && !isTemplate;
  });

  return Promise.all(
    filteringEnvironmentFileNames.map(async function createEnvironmentFileNote(fileName) {
      const environmentFile = await readFile(join(fastlaneFolder, fileName), 'utf8');
      // A line such as KEY=value or export KEY=value; captures the key name.
      const keyPattern = /^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=/gm;
      const keyNames = Array.from(
        environmentFile.matchAll(keyPattern),
        function pickKeyName(keyLine) {
          return keyLine[1];
        },
      );
      const environmentNote: MigrationNote = {
        level: 'manual',
        message: `fastlane/${fileName} sets ${keyNames.join(', ')}. Values were not copied; set them in your shell or CI.`,
      };

      return environmentNote;
    }),
  );
}

/** The App Store listing per locale from fastlane/metadata/<locale>, or null when there is none. */
async function loadAppleListing(metadataFolder: string): Promise<AppleStoreListing | null> {
  const filteringLocales = (await listFolderNames(metadataFolder)).filter(isLocaleFolderName);
  const localeListings = await Promise.all(
    filteringLocales.map(function loadLocale(locale) {
      return loadAppleLocaleListing(join(metadataFolder, locale));
    }),
  );
  const appleListing: AppleStoreListing = {};

  for (const [localeIndex, locale] of filteringLocales.entries()) {
    const localeListing = localeListings[localeIndex];
    const hasLocaleListing = localeListing != null;

    if (hasLocaleListing) {
      appleListing[locale] = localeListing;
    }
  }

  const hasNoListing = Object.keys(appleListing).length == 0;

  if (hasNoListing) {
    return null;
  }

  return appleListing;
}

async function loadAppleLocaleListing(localeFolder: string): Promise<AppleLocaleListing | null> {
  const appInfo: AppInfoListing = {};
  const appStoreVersion: AppStoreVersionListing = {};

  await Promise.all([
    ...APP_INFO_LISTING_FILES.map(async function loadAppInfoField(listingFile) {
      const fieldWords = await loadListingFile(join(localeFolder, listingFile.fileName));
      const hasFieldWords = fieldWords != null;

      if (hasFieldWords) {
        appInfo[listingFile.field] = fieldWords;
      }
    }),
    ...VERSION_LISTING_FILES.map(async function loadVersionField(listingFile) {
      const fieldWords = await loadListingFile(join(localeFolder, listingFile.fileName));
      const hasFieldWords = fieldWords != null;

      if (hasFieldWords) {
        appStoreVersion[listingFile.field] = fieldWords;
      }
    }),
  ]);

  const localeListing: AppleLocaleListing = {};
  const hasAppInfo = Object.keys(appInfo).length > 0;

  if (hasAppInfo) {
    localeListing.appInfo = appInfo;
  }

  const hasAppStoreVersion = Object.keys(appStoreVersion).length > 0;

  if (hasAppStoreVersion) {
    localeListing.appStoreVersion = appStoreVersion;
  }

  const hasNoLocaleListing = !hasAppInfo && !hasAppStoreVersion;

  if (hasNoLocaleListing) {
    return null;
  }

  return localeListing;
}

/** The Play listing per locale from fastlane/metadata/android/<locale>, or null when there is none. */
async function loadPlayListing(androidMetadataFolder: string): Promise<PlayStoreListing | null> {
  const filteringLocales = (await listFolderNames(androidMetadataFolder)).filter(
    isLocaleFolderName,
  );
  const playListing: PlayStoreListing = {};

  await Promise.all(
    filteringLocales.map(async function loadPlayLocale(locale) {
      const localeListing: PlayListing = {};

      await Promise.all(
        PLAY_LISTING_FILES.map(async function loadPlayField(listingFile) {
          const fieldWords = await loadListingFile(
            join(androidMetadataFolder, locale, listingFile.fileName),
          );
          const hasFieldWords = fieldWords != null;

          if (hasFieldWords) {
            localeListing[listingFile.field] = fieldWords;
          }
        }),
      );

      const hasLocaleListing = Object.keys(localeListing).length > 0;

      if (hasLocaleListing) {
        playListing[locale] = localeListing;
      }
    }),
  );

  const hasNoListing = Object.keys(playListing).length == 0;

  if (hasNoListing) {
    return null;
  }

  return playListing;
}

function isLocaleFolderName(folderName: string): boolean {
  // A store locale such as en-US, de-DE, or zh-Hans; skips default, android, and review_information.
  const localePattern = /^[a-z]{2,3}(-[A-Za-z0-9]+)*$/;

  return localePattern.test(folderName);
}

/** One listing field file, trimmed, or null when it is missing or empty. */
async function loadListingFile(filePath: string): Promise<string | null> {
  const listingFile = await loadOptionalFile(filePath);
  const fieldWords = listingFile?.trim();
  const hasFieldWords = fieldWords != null && fieldWords.length > 0;

  if (!hasFieldWords) {
    return null;
  }

  return fieldWords;
}

interface FastlaneAppIds {
  projectFolder: string;
  bundleId: string | null;
  packageName: string | null;
  scheme: string | null;
  playTrack: string | null;
}

function createFastlaneLaunchSettings(appIds: FastlaneAppIds): LaunchSettings {
  const name = basename(appIds.projectFolder);
  const settings: LaunchSettings = { name, projectPath: '.' };
  const bundleId = appIds.bundleId;
  const hasBundleId = bundleId != null;

  if (hasBundleId) {
    const iosApp: IosAppSettings = {
      name,
      bundleId,
      version: '1.0.0',
      buildNumber: 1,
      scheme: appIds.scheme ?? safeName(name),
      projectPath: '.',
    };

    settings.ios = iosApp;
  }

  const packageName = appIds.packageName;
  const hasPackageName = packageName != null;

  if (hasPackageName) {
    const androidApp: AndroidAppSettings = {
      name,
      packageName,
      version: '1.0.0',
      versionCode: 1,
      track: appIds.playTrack ?? 'production',
      projectPath: '.',
    };

    settings.android = androidApp;
  }

  const hasNoApp = !hasBundleId && !hasPackageName;

  if (hasNoApp) {
    throw new Error(
      'fastlane has no app_identifier or package_name in the Appfile or Supplyfile. Add one, or run launch init.',
    );
  }

  return settings;
}
