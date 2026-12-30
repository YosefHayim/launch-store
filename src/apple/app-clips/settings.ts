import {
  requireChoice,
  requireFields,
  requireKnownFields,
  requireString,
} from '#src/unknown-fields';

const APPLE_APP_CLIP_LABEL = 'ios.appClip';

const APP_CLIP_FIELDS = ['action', 'localizations'] as const;

const APP_CLIP_LOCALIZATION_FIELDS = ['subtitle'] as const;

/**
 * The button text on the App Clip card.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/appclipaction
 */
const APP_CLIP_ACTIONS = ['OPEN', 'VIEW', 'PLAY'] as const;

export type AppClipAction = (typeof APP_CLIP_ACTIONS)[number];

/** The App Clip card text in one locale. */
export interface AppClipLocalization {
  subtitle: string;
}

/** Each locale, such as en-US, with its App Clip card text. */
export type AppClipLocalizations = Record<string, AppClipLocalization>;

export interface AppleAppClip {
  action?: AppClipAction;
  localizations: AppClipLocalizations;
}

export function parseAppleAppClip(candidate: unknown): AppleAppClip | undefined {
  if (candidate == null) {
    return undefined;
  }

  const fields = requireKnownFields(candidate, APP_CLIP_FIELDS, APPLE_APP_CLIP_LABEL);
  const appClip: AppleAppClip = {
    localizations: parseLocalizations(
      fields['localizations'],
      `${APPLE_APP_CLIP_LABEL}.localizations`,
    ),
  };

  if (fields['action'] != null) {
    appClip.action = requireChoice(
      fields['action'],
      APP_CLIP_ACTIONS,
      `${APPLE_APP_CLIP_LABEL}.action`,
    );
  }

  return appClip;
}

function parseLocalizations(candidate: unknown, label: string): AppClipLocalizations {
  const fields = requireFields(candidate, label);
  const localizations: AppClipLocalizations = {};

  for (const [locale, localizationCandidate] of Object.entries(fields)) {
    const localeLabel = `${label}.${locale}`;
    const localizationFields = requireKnownFields(
      localizationCandidate,
      APP_CLIP_LOCALIZATION_FIELDS,
      localeLabel,
    );

    localizations[locale] = {
      subtitle: requireString(localizationFields, 'subtitle', `${localeLabel}.subtitle`),
    };
  }

  if (Object.keys(localizations).length == 0) {
    throw new Error(`${label} must have at least one locale.`);
  }

  return localizations;
}
