import { requireFields, requireKnownFields, requireString } from '#src/unknown-fields';

const APPLE_CUSTOM_PRODUCT_PAGES_LABEL = 'ios.customProductPages';

const CUSTOM_PRODUCT_PAGE_FIELDS = ['visible', 'deepLink', 'localizations'] as const;

const CUSTOM_PRODUCT_PAGE_LOCALIZATION_FIELDS = ['promotionalText'] as const;

/** The page text in one locale. */
export interface CustomProductPageLocalization {
  promotionalText: string;
}

/** Each locale, such as en-US, with its page text. */
export type CustomProductPageLocalizations = Record<string, CustomProductPageLocalization>;

export interface AppleCustomProductPage {
  visible?: boolean;
  deepLink?: string;
  localizations: CustomProductPageLocalizations;
}

/** Each custom product page keyed by its name. */
export type AppleCustomProductPages = Record<string, AppleCustomProductPage>;

export function parseAppleCustomProductPages(
  candidate: unknown,
): AppleCustomProductPages | undefined {
  if (candidate == null) {
    return undefined;
  }

  const fields = requireFields(candidate, APPLE_CUSTOM_PRODUCT_PAGES_LABEL);
  const customProductPages: AppleCustomProductPages = {};

  for (const [pageName, pageCandidate] of Object.entries(fields)) {
    customProductPages[pageName] = parseCustomProductPage(
      pageCandidate,
      `${APPLE_CUSTOM_PRODUCT_PAGES_LABEL}.${pageName}`,
    );
  }

  return customProductPages;
}

function parseCustomProductPage(candidate: unknown, label: string): AppleCustomProductPage {
  const fields = requireKnownFields(candidate, CUSTOM_PRODUCT_PAGE_FIELDS, label);
  const customProductPage: AppleCustomProductPage = {
    localizations: parseLocalizations(fields['localizations'], `${label}.localizations`),
  };
  const plannedVisible = fields['visible'];

  if (plannedVisible != null) {
    if (typeof plannedVisible != 'boolean') {
      throw new Error(`${label}.visible must be true or false.`);
    }

    customProductPage.visible = plannedVisible;
  }

  if (fields['deepLink'] != null) {
    customProductPage.deepLink = requireString(fields, 'deepLink', `${label}.deepLink`);
  }

  return customProductPage;
}

function parseLocalizations(candidate: unknown, label: string): CustomProductPageLocalizations {
  const fields = requireFields(candidate, label);
  const localizations: CustomProductPageLocalizations = {};

  for (const [locale, localizationCandidate] of Object.entries(fields)) {
    const localeLabel = `${label}.${locale}`;
    const localizationFields = requireKnownFields(
      localizationCandidate,
      CUSTOM_PRODUCT_PAGE_LOCALIZATION_FIELDS,
      localeLabel,
    );

    localizations[locale] = {
      promotionalText: requireString(
        localizationFields,
        'promotionalText',
        `${localeLabel}.promotionalText`,
      ),
    };
  }

  if (Object.keys(localizations).length == 0) {
    throw new Error(`${label} must have at least one locale.`);
  }

  return localizations;
}
