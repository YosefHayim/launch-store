import { parsePlayStoreImages, type PlayStoreImages } from '#src/google-play/store-images';
import { parsePlayTesters, type PlayTesters } from '#src/google-play/testers';
import { parsePlayCountries } from '#src/google-play/countries';
import {
  parsePlayOneTimeProducts,
  type PlayOneTimeProducts,
} from '#src/google-play/one-time-products/settings';
import { parsePlayStoreListing, type PlayStoreListing } from '#src/google-play/store-listing';
import {
  parsePlaySubscriptions,
  type PlaySubscriptions,
} from '#src/google-play/subscriptions/settings';
import { requireFields, requireKnownFields, requireString } from '#src/unknown-fields';
import { requireWholeNumber } from '#src/unknown-fields';

export interface AndroidAppSettings {
  name: string;
  packageName: string;
  version: string;
  versionCode: number;
  track: string;
  projectPath: string;
  releaseNotes?: Record<string, string> | undefined;
  rolloutFraction?: number | undefined;
  listing?: PlayStoreListing | undefined;
  images?: PlayStoreImages | undefined;
  /** Path to the Data safety CSV exported from Play Console, from the top-level projectPath. */
  dataSafety?: string | undefined;
  /** Google Group emails per testing track; the full set for each track listed. */
  testers?: PlayTesters | undefined;
  /** One-time products per product ID, with listings per language and one price. */
  oneTimeProducts?: PlayOneTimeProducts | undefined;
  /** Subscriptions per product ID, with listings per language and auto-renewing base plans. */
  subscriptions?: PlaySubscriptions | undefined;
  /** Country codes such as US where the production track is available; checked, not set. */
  countries?: string[] | undefined;
}

/** Every setting android may have, in the order launch writes them to the settings file. */
export const ANDROID_SETTING_NAMES = [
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

export function parseAndroidAppSettings(candidate: unknown): AndroidAppSettings | null {
  if (candidate == null) {
    return null;
  }

  const fields = requireKnownFields(candidate, ANDROID_SETTING_NAMES, 'android');

  return {
    name: requireString(fields, 'name', 'android.name'),
    packageName: requireString(fields, 'packageName', 'android.packageName'),
    version: requireString(fields, 'version', 'android.version'),
    versionCode: requireWholeNumber(fields['versionCode'], 'android.versionCode'),
    track: requireString(fields, 'track', 'android.track'),
    projectPath: requireString(fields, 'projectPath', 'android.projectPath'),
    releaseNotes: parseReleaseNotes(fields['releaseNotes']),
    rolloutFraction: parseRolloutFraction(fields['rolloutFraction']),
    listing: parsePlayStoreListing(fields['listing']) ?? undefined,
    images: parsePlayStoreImages(fields['images']) ?? undefined,
    dataSafety: parseDataSafetyPath(fields),
    testers: parsePlayTesters(fields['testers']) ?? undefined,
    oneTimeProducts: parsePlayOneTimeProducts(fields['oneTimeProducts']) ?? undefined,
    subscriptions: parsePlaySubscriptions(fields['subscriptions']) ?? undefined,
    countries: parsePlayCountries(fields['countries']) ?? undefined,
  };
}

function parseDataSafetyPath(fields: Record<string, unknown>): string | undefined {
  if (fields['dataSafety'] == null) {
    return undefined;
  }

  return requireString(fields, 'dataSafety', 'android.dataSafety');
}

function parseReleaseNotes(candidate: unknown): Record<string, string> | undefined {
  if (candidate == null) {
    return undefined;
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

function parseRolloutFraction(candidate: unknown): number | undefined {
  if (candidate == null) {
    return undefined;
  }

  const isFractionBetweenZeroAndOne =
    typeof candidate == 'number' && candidate > 0 && candidate < 1;

  if (!isFractionBetweenZeroAndOne) {
    throw new Error('android.rolloutFraction must be a number between 0 and 1.');
  }

  return candidate;
}
