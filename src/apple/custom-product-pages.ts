// Custom product pages that launch keeps in line with ios.customProductPages in launch.config.ts.
// Each page is keyed by its name. launch creates a missing page with its first version and
// sets its deep link and promotional text per locale. It changes the deep link and text only
// while the page has a version that is being prepared or was rejected, because Apple locks a
// version once it is sent for review. launch never deletes a page or a locale, and page
// screenshots, previews, and the review submission stay in App Store Connect.

import {
  pickAttribute,
  pickCreatedResource,
  pickNextPageUrl,
  pickResources,
  type AppleReleaseClient,
  type AppleResource,
} from '#src/apple/client';
import type { LaunchSettings } from '#src/settings/launch-settings';
import type {
  StoreAccess,
  StoreChange,
  StoreSurface,
  SurfacePlan,
} from '#src/store-sync/store-surface';
import { requireFields, requireKnownFields, requireString } from '#src/unknown-fields';

const APPLE_CUSTOM_PRODUCT_PAGES_LABEL = 'ios.customProductPages';

const CUSTOM_PRODUCT_PAGE_FIELDS = ['visible', 'deepLink', 'localizations'] as const;

const CUSTOM_PRODUCT_PAGE_LOCALIZATION_FIELDS = ['promotionalText'] as const;

/**
 * The page version states in which the deep link and text can still change.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/appcustomproductpageversion/attributes-data.dictionary
 */
const EDITABLE_VERSION_STATES = ['PREPARE_FOR_SUBMISSION', 'REJECTED'];

/** The page version state Apple gives a version after a newer one replaces it. */
const REPLACED_VERSION_STATUS = 'REPLACED_WITH_NEW_VERSION';

/** The id that ties the new version to its localizations inside one create request. */
const NEW_VERSION_LOCAL_ID = '${new-version}';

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

/** What App Store Connect has now for one page: the page, its version to compare, and that version's localizations. */
interface LiveCustomProductPage {
  page: AppleResource;
  version: AppleResource | null;
  localizations: Map<string, AppleResource>;
}

/** One page to create or update, with what App Store Connect has now. */
interface CustomProductPageWrite {
  pageName: string;
  plannedPage: AppleCustomProductPage;
  livePage: LiveCustomProductPage | null;
}

export function parseAppleCustomProductPages(candidate: unknown): AppleCustomProductPages | null {
  const isMissing = candidate == null;

  if (isMissing) {
    return null;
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
  const hasVisible = plannedVisible != null;

  if (hasVisible) {
    const isBoolean = typeof plannedVisible == 'boolean';

    if (!isBoolean) {
      throw new Error(`${label}.visible must be true or false.`);
    }

    customProductPage.visible = plannedVisible;
  }

  const hasDeepLink = fields['deepLink'] != null;

  if (hasDeepLink) {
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

  const hasNoLocales = Object.keys(localizations).length == 0;

  if (hasNoLocales) {
    throw new Error(`${label} must have at least one locale.`);
  }

  return localizations;
}

export const appleCustomProductPagesSurface: StoreSurface = {
  name: 'custom product pages',
  store: 'apple',
  planChanges: planAppleCustomProductPages,
};

async function planAppleCustomProductPages(
  settings: LaunchSettings,
  storeAccess: StoreAccess,
): Promise<SurfacePlan | null> {
  const iosApp = settings.ios;
  const plannedPages = iosApp?.customProductPages;
  const hasNoPlannedPages = iosApp == null || plannedPages == null;

  if (hasNoPlannedPages) {
    return null;
  }

  const client = await storeAccess.getAppleClient();
  const app = await client.findApp(iosApp.bundleId);
  const livePageResources = await listCustomProductPages(client, app.id);
  const changes: StoreChange[] = [];
  const pageWrites: CustomProductPageWrite[] = [];

  for (const [pageName, plannedPage] of Object.entries(plannedPages)) {
    const livePageResource = livePageResources.get(pageName) ?? null;
    let livePage: LiveCustomProductPage | null = null;
    const hasLivePage = livePageResource != null;

    if (hasLivePage) {
      // biome-ignore lint/performance/noAwaitInLoops: one page at a time keeps a failure easy to trace.
      livePage = await getLiveCustomProductPage(client, livePageResource);
    }

    const visibleChanges = listVisibleChanges(pageName, plannedPage, livePage);
    const versionChanges = listVersionChanges(pageName, plannedPage, livePage);
    const hasNoPageChanges = visibleChanges.length == 0 && versionChanges.length == 0;

    if (hasNoPageChanges) {
      continue;
    }

    const liveVersionStatus = pickAttribute(livePage?.version, 'state');
    const isLockedVersion =
      hasLivePage &&
      versionChanges.length > 0 &&
      !EDITABLE_VERSION_STATES.some(function isLiveVersionState(editableStatus) {
        return editableStatus == liveVersionStatus;
      });

    if (isLockedVersion) {
      throw new Error(
        `The custom product page "${pageName}" has no version that can change; its latest version is ${String(liveVersionStatus)}. Create a new version in App Store Connect, then run sync again.`,
      );
    }

    changes.push(...visibleChanges, ...versionChanges);
    pageWrites.push({ pageName, plannedPage, livePage });
  }

  async function applyChanges(): Promise<void> {
    for (const pageWrite of pageWrites) {
      // biome-ignore lint/performance/noAwaitInLoops: one page at a time keeps a failure easy to trace.
      await saveCustomProductPage(client, app.id, pageWrite);
    }
  }

  return {
    surface: appleCustomProductPagesSurface.name,
    store: appleCustomProductPagesSurface.store,
    changes,
    manualBlockers: [],
    applyChanges,
  };
}

/** Whether the page shows on the App Store, as the text a plan shows, or null when it is not known. */
function pickLiveVisible(livePage: LiveCustomProductPage | null): string | null {
  const liveVisible = livePage?.page.attributes?.['visible'];
  const isBoolean = typeof liveVisible == 'boolean';

  if (!isBoolean) {
    return null;
  }

  return String(liveVisible);
}

function listVisibleChanges(
  pageName: string,
  plannedPage: AppleCustomProductPage,
  livePage: LiveCustomProductPage | null,
): StoreChange[] {
  const plannedVisible = plannedPage.visible;
  // A field left out of the settings file keeps its store value.
  const hasNoPlannedVisible = plannedVisible == null;

  if (hasNoPlannedVisible) {
    return [];
  }

  const planned = String(plannedVisible);
  const live = pickLiveVisible(livePage);
  const isChanged = planned != live;

  if (!isChanged) {
    return [];
  }

  return [{ field: `${pageName}.visible`, live, planned }];
}

/** The deep link and text changes, which all belong to the page version. */
function listVersionChanges(
  pageName: string,
  plannedPage: AppleCustomProductPage,
  livePage: LiveCustomProductPage | null,
): StoreChange[] {
  const changes: StoreChange[] = [];
  const plannedDeepLink = plannedPage.deepLink ?? null;
  const liveDeepLink = pickAttribute(livePage?.version, 'deepLink');
  const isDeepLinkChanged = plannedDeepLink != null && plannedDeepLink != liveDeepLink;

  if (isDeepLinkChanged) {
    changes.push({ field: `${pageName}.deepLink`, live: liveDeepLink, planned: plannedDeepLink });
  }

  for (const [locale, plannedLocalization] of Object.entries(plannedPage.localizations)) {
    const planned = plannedLocalization.promotionalText;
    const live = pickAttribute(livePage?.localizations.get(locale), 'promotionalText');
    const isChanged = planned != live;

    if (isChanged) {
      changes.push({
        field: `${pageName}.localizations.${locale}.promotionalText`,
        live,
        planned,
      });
    }
  }

  return changes;
}

/**
 * Every custom product page of the app, keyed by name.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-appcustomproductpages
 */
async function listCustomProductPages(
  client: AppleReleaseClient,
  appId: string,
): Promise<Map<string, AppleResource>> {
  const livePages = new Map<string, AppleResource>();
  let pageUrl: string | null =
    `/apps/${appId}/appCustomProductPages?fields[appCustomProductPages]=name,visible&limit=200`;

  while (pageUrl != null) {
    // biome-ignore lint/performance/noAwaitInLoops: each page of results names the next one.
    const pageDocument = await client.request('GET', pageUrl);

    for (const livePage of pickResources(pageDocument)) {
      const pageName = pickAttribute(livePage, 'name');
      const hasPageName = pageName != null;

      if (hasPageName) {
        livePages.set(pageName, livePage);
      }
    }

    pageUrl = pickNextPageUrl(pageDocument);
  }

  return livePages;
}

/**
 * The page with the version to compare: the version still being prepared or rejected, or
 * else the newest version Apple has not replaced, and that version's localizations.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-appcustomproductpages-_id_-appcustomproductpageversions
 */
async function getLiveCustomProductPage(
  client: AppleReleaseClient,
  page: AppleResource,
): Promise<LiveCustomProductPage> {
  const versionsDocument = await client.request(
    'GET',
    `/appCustomProductPages/${page.id}/appCustomProductPageVersions?fields[appCustomProductPageVersions]=version,state,deepLink&limit=200`,
  );
  const liveVersions = pickResources(versionsDocument);
  const editableVersion = liveVersions.find(function isEditableVersion(liveVersion) {
    return EDITABLE_VERSION_STATES.some(function isLiveVersionState(editableStatus) {
      return editableStatus == pickAttribute(liveVersion, 'state');
    });
  });
  const currentVersion = liveVersions.find(function isCurrentVersion(liveVersion) {
    return pickAttribute(liveVersion, 'state') != REPLACED_VERSION_STATUS;
  });
  const version = editableVersion ?? currentVersion ?? null;
  let localizations = new Map<string, AppleResource>();
  const hasVersion = version != null;

  if (hasVersion) {
    localizations = await listVersionLocalizations(client, version.id);
  }

  return { page, version, localizations };
}

/**
 * The localizations of one page version, keyed by locale.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-appcustomproductpageversions-_id_-appcustomproductpagelocalizations
 */
async function listVersionLocalizations(
  client: AppleReleaseClient,
  versionId: string,
): Promise<Map<string, AppleResource>> {
  const localizationsDocument = await client.request(
    'GET',
    `/appCustomProductPageVersions/${versionId}/appCustomProductPageLocalizations?fields[appCustomProductPageLocalizations]=locale,promotionalText&limit=200`,
  );
  const liveLocalizations = new Map<string, AppleResource>();

  for (const liveLocalization of pickResources(localizationsDocument)) {
    const locale = pickAttribute(liveLocalization, 'locale');
    const hasLocale = locale != null;

    if (hasLocale) {
      liveLocalizations.set(locale, liveLocalization);
    }
  }

  return liveLocalizations;
}

/**
 * Creates a missing page or updates a changed one.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-appcustomproductpages-_id_
 */
async function saveCustomProductPage(
  client: AppleReleaseClient,
  appId: string,
  pageWrite: CustomProductPageWrite,
): Promise<void> {
  const { pageName, plannedPage, livePage } = pageWrite;
  let pageId: string;
  const hasLivePage = livePage != null;

  if (hasLivePage) {
    pageId = livePage.page.id;
    await saveVersionChanges(client, plannedPage, livePage);
  } else {
    pageId = await createCustomProductPage(client, appId, pageName, plannedPage);
  }

  const visibleChanges = listVisibleChanges(pageName, plannedPage, livePage);
  const isVisibleChanged = visibleChanges.length > 0;

  if (isVisibleChanged) {
    await client.request('PATCH', `/appCustomProductPages/${pageId}`, {
      data: {
        type: 'appCustomProductPages',
        id: pageId,
        attributes: { visible: plannedPage.visible },
      },
    });
  }
}

/**
 * Creates the page with its first version and every locale in one request.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-appcustomproductpages
 */
async function createCustomProductPage(
  client: AppleReleaseClient,
  appId: string,
  pageName: string,
  plannedPage: AppleCustomProductPage,
): Promise<string> {
  const versionLink = {
    data: { type: 'appCustomProductPageVersions', id: NEW_VERSION_LOCAL_ID },
  };
  const versionAttributes: Record<string, string> = {};
  const plannedDeepLink = plannedPage.deepLink;
  const hasDeepLink = plannedDeepLink != null;

  if (hasDeepLink) {
    versionAttributes['deepLink'] = plannedDeepLink;
  }

  const newLocalizations = Object.entries(plannedPage.localizations).map(
    function createNewLocalization([locale, plannedLocalization]) {
      return {
        type: 'appCustomProductPageLocalizations',
        id: `\${new-localization-${locale}}`,
        attributes: { locale, promotionalText: plannedLocalization.promotionalText },
        relationships: { appCustomProductPageVersion: versionLink },
      };
    },
  );
  const createdDocument = await client.request('POST', '/appCustomProductPages', {
    data: {
      type: 'appCustomProductPages',
      attributes: { name: pageName },
      relationships: {
        app: { data: { type: 'apps', id: appId } },
        appCustomProductPageVersions: { data: [versionLink.data] },
      },
    },
    included: [
      {
        type: 'appCustomProductPageVersions',
        id: NEW_VERSION_LOCAL_ID,
        attributes: versionAttributes,
      },
      ...newLocalizations,
    ],
  });

  return pickCreatedResource(createdDocument).id;
}

/**
 * Updates the deep link and the text of the version being prepared.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-appcustomproductpageversions-_id_
 */
async function saveVersionChanges(
  client: AppleReleaseClient,
  plannedPage: AppleCustomProductPage,
  livePage: LiveCustomProductPage,
): Promise<void> {
  const liveVersion = livePage.version;
  const hasNoVersion = liveVersion == null;

  if (hasNoVersion) {
    throw new Error(
      `The custom product page ${livePage.page.id} has no version. Create one in App Store Connect, then run sync again.`,
    );
  }

  const plannedDeepLink = plannedPage.deepLink;
  const isDeepLinkChanged =
    plannedDeepLink != null && plannedDeepLink != pickAttribute(liveVersion, 'deepLink');

  if (isDeepLinkChanged) {
    await client.request('PATCH', `/appCustomProductPageVersions/${liveVersion.id}`, {
      data: {
        type: 'appCustomProductPageVersions',
        id: liveVersion.id,
        attributes: { deepLink: plannedDeepLink },
      },
    });
  }

  for (const [locale, plannedLocalization] of Object.entries(plannedPage.localizations)) {
    // biome-ignore lint/performance/noAwaitInLoops: one locale at a time keeps a failure easy to trace.
    await saveVersionLocalization(client, liveVersion.id, locale, {
      promotionalText: plannedLocalization.promotionalText,
      liveLocalization: livePage.localizations.get(locale) ?? null,
    });
  }
}

/**
 * Creates a missing localization or updates changed text.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-appcustomproductpagelocalizations
 * @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-appcustomproductpagelocalizations-_id_
 */
async function saveVersionLocalization(
  client: AppleReleaseClient,
  versionId: string,
  locale: string,
  localizationWrite: { promotionalText: string; liveLocalization: AppleResource | null },
): Promise<void> {
  const { promotionalText: promotionalMessage, liveLocalization } = localizationWrite;
  const hasLiveLocalization = liveLocalization != null;

  if (hasLiveLocalization) {
    const isPromotionalMessageChanged =
      promotionalMessage != pickAttribute(liveLocalization, 'promotionalText');

    if (isPromotionalMessageChanged) {
      await client.request('PATCH', `/appCustomProductPageLocalizations/${liveLocalization.id}`, {
        data: {
          type: 'appCustomProductPageLocalizations',
          id: liveLocalization.id,
          attributes: { promotionalText: promotionalMessage },
        },
      });
    }

    return;
  }

  await client.request('POST', '/appCustomProductPageLocalizations', {
    data: {
      type: 'appCustomProductPageLocalizations',
      attributes: { locale, promotionalText: promotionalMessage },
      relationships: {
        appCustomProductPageVersion: {
          data: { type: 'appCustomProductPageVersions', id: versionId },
        },
      },
    },
  });
}
