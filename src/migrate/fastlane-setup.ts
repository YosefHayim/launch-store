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

import { safeName } from '#src/cli/init/app-ids';
import {
  listFolderNames,
  loadOptionalFile,
  type MigratedSetup,
  type MigrationNote,
} from '#src/migrate/migrated-setup';
import type { AndroidAppSettings } from '#src/settings/android-app';
import type { IosAppSettings } from '#src/settings/ios-app';
import type { LaunchSettings } from '#src/settings/launch-settings';
import { loadAppleListing, loadPlayListing } from '#src/migrate/fastlane-listings';
import { listLaneNotes } from '#src/migrate/fastlane-lanes';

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

  if (metadataNames.includes('review_information')) {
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

  if (fastlaneFolderFile != null) {
    return fastlaneFolderFile;
  }

  return loadOptionalFile(join(projectFolder, fileName));
}

/** The quoted string a Ruby setting line sets, or null when the line is missing or not a plain string. */
function pickRubyString(rubyCode: string | null, settingName: string): string | null {
  if (rubyCode == null) {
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
  if (fastfile == null) {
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

  if (playKeyPath != null) {
    notes.push({
      level: 'manual',
      message: `fastlane reads the Play service account key ${playKeyPath}. Save that key in the macOS keychain with launch init; the file was not copied.`,
    });
  }

  return notes;
}

// The Matchfile git_url can hold an access token, so only the type and storage mode are read.
function listCodeSigningNotes(matchfile: string | null): MigrationNote[] {
  if (matchfile == null) {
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

// .env files hold secrets; only the key names are read.
async function listEnvironmentFileNotes(fastlaneFolder: string): Promise<MigrationNote[]> {
  const folderNames = await listFolderNames(fastlaneFolder);
  const environmentFileNames = folderNames.filter(function isEnvironmentFile(fileName) {
    const isTemplate = fileName == '.env.example' || fileName == '.env.sample';

    return fileName.startsWith('.env') && !isTemplate;
  });

  return Promise.all(
    environmentFileNames.map(async function createEnvironmentFileNote(fileName) {
      const environmentFile = await readFile(join(fastlaneFolder, fileName), 'utf8');
      const keyNames = listEnvironmentKeyNames(environmentFile);
      const environmentNote: MigrationNote = {
        level: 'manual',
        message: `fastlane/${fileName} sets ${keyNames.join(', ')}. Values were not copied; set them in your shell or CI.`,
      };

      return environmentNote;
    }),
  );
}

function listEnvironmentKeyNames(environmentFile: string): (string | undefined)[] {
  // A line such as KEY=value or export KEY=value; captures the key name.
  const keyPattern = /^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=/gm;

  return Array.from(environmentFile.matchAll(keyPattern), function pickKeyName(keyLine) {
    return keyLine[1];
  });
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
