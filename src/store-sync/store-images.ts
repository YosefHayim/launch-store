// Store images that launch keeps in line with launch.config.ts: ordered lists of
// image files per language and group, compared with the store by file hash.

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import type { StoreChange } from '#src/store-sync/store-surface';
import { requireFields } from '#src/unknown-fields';

/** File paths in store order, keyed by image group, such as a device type. */
export type ImageFilesByGroup = Record<string, string[]>;

/** Keyed by store language, such as en-US. */
export type ImageFilesByLanguage = Record<string, ImageFilesByGroup>;

export interface ImageListRules {
  label: string;
  /** null when the store accepts any group name. */
  imageLimitsByGroup: ReadonlyMap<string, number> | null;
  defaultImageLimit: number;
}

const SHORT_HASH_LENGTH = 12;
const SHA256_HEX_LENGTH = 64;

export function parseImageFilesByLanguage(
  candidate: unknown,
  rules: ImageListRules,
): ImageFilesByLanguage | null {
  const isMissing = candidate == null;

  if (isMissing) {
    return null;
  }

  const groupsByLanguage = requireFields(candidate, rules.label);
  const imageFilesByLanguage: ImageFilesByLanguage = {};

  for (const [language, languageCandidate] of Object.entries(groupsByLanguage)) {
    const languageLabel = `${rules.label}.${language}`;
    const filesByGroup = requireFields(languageCandidate, languageLabel);
    const imageFilesByGroup: ImageFilesByGroup = {};

    for (const [group, groupCandidate] of Object.entries(filesByGroup)) {
      const groupLabel = `${languageLabel}.${group}`;
      const imageLimit = getImageLimit(group, groupLabel, rules);

      imageFilesByGroup[group] = parseImageFileList(groupCandidate, groupLabel, imageLimit);
    }

    imageFilesByLanguage[language] = imageFilesByGroup;
  }

  return imageFilesByLanguage;
}

function getImageLimit(group: string, groupLabel: string, rules: ImageListRules): number {
  const imageLimitsByGroup = rules.imageLimitsByGroup;
  const acceptsAnyGroup = imageLimitsByGroup == null;

  if (acceptsAnyGroup) {
    return rules.defaultImageLimit;
  }

  const imageLimit = imageLimitsByGroup.get(group);
  const isKnownGroup = imageLimit != null;

  if (!isKnownGroup) {
    const knownGroups = [...imageLimitsByGroup.keys()].join(', ');

    throw new Error(`${groupLabel} is not a known image group. Use one of: ${knownGroups}.`);
  }

  return imageLimit;
}

function parseImageFileList(candidate: unknown, groupLabel: string, imageLimit: number): string[] {
  const isFileList = Array.isArray(candidate);

  if (!isFileList) {
    throw new Error(`${groupLabel} must be a list of file paths.`);
  }

  const isOverLimit = candidate.length > imageLimit;

  if (isOverLimit) {
    throw new Error(`${groupLabel} allows at most ${String(imageLimit)} images.`);
  }

  return candidate.map(function requireFilePath(filePath: unknown, position: number) {
    const isFilePath = typeof filePath == 'string' && filePath.length > 0;

    if (!isFilePath) {
      throw new Error(`${groupLabel}[${String(position)}] must be a file path.`);
    }

    return filePath;
  });
}

/** The sha256 hex digest of the file, which the stores also report for each image. */
export async function getImageFileHash(filePath: string): Promise<string> {
  const imageBytes = await readFile(filePath);

  return createHash('sha256').update(imageBytes).digest('hex');
}

export function getShortImageHash(imageHash: string): string {
  return `sha256:${imageHash.slice(0, SHORT_HASH_LENGTH)}`;
}

/** One change for the whole group when the live images differ in any position. */
export function listImageGroupChanges(
  field: string,
  liveImageNames: readonly string[],
  plannedImageHashes: readonly string[],
): StoreChange[] {
  const hasSameLength = liveImageNames.length == plannedImageHashes.length;
  const hasSameImages =
    hasSameLength &&
    liveImageNames.every(function isSameImage(liveImageName, position) {
      return liveImageName == plannedImageHashes[position];
    });

  if (hasSameImages) {
    return [];
  }

  return [
    {
      field,
      live: describeImageList(liveImageNames),
      planned: describeImageList(plannedImageHashes),
    },
  ];
}

function describeImageList(imageNames: readonly string[]): string | null {
  const isEmpty = imageNames.length == 0;

  if (isEmpty) {
    return null;
  }

  return imageNames
    .map(function shortenImageName(imageName) {
      const isFullHash = imageName.length == SHA256_HEX_LENGTH;

      if (isFullHash) {
        return getShortImageHash(imageName);
      }

      return imageName;
    })
    .join(', ');
}
