import { parseImageFilesByLanguage, type ImageFilesByLanguage } from '#src/store-sync/store-images';

/** @see https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications */
export const SCREENSHOTS_PER_GROUP = 10;

/** Keyed by App Store locale, then by placement group, such as APP_IPHONE_67. */
export type AppleScreenshots = ImageFilesByLanguage;

export function parseAppleScreenshots(candidate: unknown): AppleScreenshots | undefined {
  return parseImageFilesByLanguage(candidate, {
    label: 'ios.screenshots',
    imageLimitsByGroup: null,
    defaultImageLimit: SCREENSHOTS_PER_GROUP,
  });
}
