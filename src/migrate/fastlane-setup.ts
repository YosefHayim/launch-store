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

import {
  createMigratedSettings,
  listFolderNames,
  loadOptionalFile,
  type MigratedSetup,
  type MigrationNote,
} from '#src/migrate/migrated-setup';
import { loadAppleListing, loadPlayListing } from '#src/migrate/fastlane-listings';
import { listLaneNotes } from '#src/migrate/fastlane-lanes';
import { isName, listWords, readQuotedText, splitAtSpaces } from '#src/migrate/setup-words';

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

  const settings = createMigratedSettings({
    name: basename(projectFolder),
    version: '1.0.0',
    bundleId: pickRubyString(appfile, 'app_identifier'),
    buildNumber: 1,
    scheme: pickFastfileScheme(fastfile),
    packageName:
      pickRubyString(appfile, 'package_name') ?? pickRubyString(supplyfile, 'package_name'),
    versionCode: 1,
    playTrack: pickRubyString(supplyfile, 'track'),
    missingAppMessage:
      'fastlane has no app_identifier or package_name in the Appfile or Supplyfile. Add one, or run launch init.',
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

/**
 * The quoted string a Ruby setting sets, such as app_identifier("com.example.app") or
 * track 'beta', or null when the setting is missing, empty or not a plain string.
 */
function pickRubyString(rubyCode: string | null, settingName: string): string | null {
  if (rubyCode == null) {
    return null;
  }

  const rubyLines = rubyCode.split('\n');

  for (const [linePosition, rubyLine] of rubyLines.entries()) {
    if (rubyLine.trimStart().startsWith(settingName)) {
      // The string may stand on a line below the opening bracket.
      const codeFromSetting = rubyLines.slice(linePosition).join('\n').trimStart();
      const settingString = readRubyString(codeFromSetting.slice(settingName.length))?.trim();

      if (settingString == '') {
        return null;
      }

      if (settingString != null) {
        return settingString;
      }
    }
  }

  return null;
}

/** The quoted string after a setting name, with or without an opening bracket before it. */
function readRubyString(codeAfterName: string): string | null {
  const trimmedCode = codeAfterName.trimStart();

  if (trimmedCode.startsWith('(')) {
    const codeInBrackets = trimmedCode.slice(1).trimStart();

    return readQuotedText(codeInBrackets);
  }

  return readQuotedText(trimmedCode);
}

function pickFastfileScheme(fastfile: string | null): string | null {
  if (fastfile == null) {
    return null;
  }

  const codeParts = fastfile.split('scheme');

  for (const partPosition of codeParts.keys()) {
    const codeBefore = codeParts.slice(0, partPosition).join('scheme');
    const codeAfter = codeParts.slice(partPosition).join('scheme').trimStart();
    // Not the end of a longer name, such as myscheme.
    const isWholeWord = listWords(codeBefore.slice(-1)).length == 0;

    if (partPosition > 0 && isWholeWord && codeAfter.startsWith(':')) {
      const schemeName = readQuotedText(codeAfter.slice(1).trimStart());

      if (schemeName != null && schemeName != '') {
        return schemeName;
      }
    }
  }

  return null;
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

/** The key names of lines such as KEY=value and export KEY=value. */
function listEnvironmentKeyNames(environmentFile: string): string[] {
  const keyNames: string[] = [];

  for (const fileLine of environmentFile.split('\n')) {
    // trim also drops the invisible byte order mark that some Windows editors put first.
    const line = fileLine.trim();
    const equalsPosition = line.indexOf('=');
    const wordsBeforeEquals = splitAtSpaces(line.slice(0, Math.max(equalsPosition, 0)));

    if (wordsBeforeEquals.length == 2 && wordsBeforeEquals[0] == 'export') {
      wordsBeforeEquals.shift();
    }

    const [keyName, extraWord] = wordsBeforeEquals;

    if (keyName != null && extraWord == null && isName(keyName)) {
      keyNames.push(keyName);
    }
  }

  return keyNames;
}
