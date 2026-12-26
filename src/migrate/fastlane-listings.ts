import { join } from 'node:path';

import type {
  AppInfoListingField,
  AppleLocaleListing,
  AppleStoreListing,
  AppInfoListing,
  AppStoreVersionListing,
  VersionListingField,
} from '#src/apple/store-listing/settings';
import { DIGITS, hasOnlyCharacters, LETTERS, LOWERCASE_LETTERS } from '#src/character-checks';
import type {
  PlayListing,
  PlayListingField,
  PlayStoreListing,
} from '#src/google-play/store-listing';
import { listFolderNames, loadOptionalFile } from '#src/migrate/migrated-setup';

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

/** The App Store listing per locale from fastlane/metadata/<locale>, or null when there is none. */
export async function loadAppleListing(metadataFolder: string): Promise<AppleStoreListing | null> {
  const locales = (await listFolderNames(metadataFolder)).filter(isLocaleFolderName);
  const localeListings = await Promise.all(
    locales.map(function loadLocale(locale) {
      return loadAppleLocaleListing(join(metadataFolder, locale));
    }),
  );
  const appleListing: AppleStoreListing = {};

  for (const [localeIndex, locale] of locales.entries()) {
    const localeListing = localeListings[localeIndex];

    if (localeListing != null) {
      appleListing[locale] = localeListing;
    }
  }

  if (Object.keys(appleListing).length == 0) {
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

      if (fieldWords != null) {
        appInfo[listingFile.field] = fieldWords;
      }
    }),
    ...VERSION_LISTING_FILES.map(async function loadVersionField(listingFile) {
      const fieldWords = await loadListingFile(join(localeFolder, listingFile.fileName));

      if (fieldWords != null) {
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
export async function loadPlayListing(
  androidMetadataFolder: string,
): Promise<PlayStoreListing | null> {
  const locales = (await listFolderNames(androidMetadataFolder)).filter(isLocaleFolderName);
  const playListing: PlayStoreListing = {};

  await Promise.all(
    locales.map(async function loadPlayLocale(locale) {
      const localeListing: PlayListing = {};

      await Promise.all(
        PLAY_LISTING_FILES.map(async function loadPlayField(listingFile) {
          const fieldWords = await loadListingFile(
            join(androidMetadataFolder, locale, listingFile.fileName),
          );

          if (fieldWords != null) {
            localeListing[listingFile.field] = fieldWords;
          }
        }),
      );

      if (Object.keys(localeListing).length > 0) {
        playListing[locale] = localeListing;
      }
    }),
  );

  if (Object.keys(playListing).length == 0) {
    return null;
  }

  return playListing;
}

/** Whether it is a store locale such as en-US, de-DE, or zh-Hans, unlike default or review_information. */
function isLocaleFolderName(folderName: string): boolean {
  const [language = '', ...regionParts] = folderName.split('-');
  const hasLanguageLength = language.length == 2 || language.length == 3;
  const isLanguage = hasLanguageLength && hasOnlyCharacters(language, LOWERCASE_LETTERS);
  const hasOnlyRegionParts = regionParts.every(function isRegionPart(regionPart) {
    return hasOnlyCharacters(regionPart, `${LETTERS}${DIGITS}`);
  });

  return isLanguage && hasOnlyRegionParts;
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
