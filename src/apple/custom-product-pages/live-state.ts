import {
  pickAttribute,
  pickNextPageUrl,
  pickResources,
  type AppleResource,
} from '#src/apple/documents';
import type { AppleRequestClient } from '#src/apple/client';

/**
 * The page version states in which the deep link and text can still change.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/appcustomproductpageversion/attributes-data.dictionary
 */
export const EDITABLE_VERSION_STATES = ['PREPARE_FOR_SUBMISSION', 'REJECTED'];

/** The page version state Apple gives a version after a newer one replaces it. */
const REPLACED_VERSION_STATUS = 'REPLACED_WITH_NEW_VERSION';

/** What App Store Connect has now for one page: the page, its version to compare, and that version's localizations. */
export interface LiveCustomProductPage {
  page: AppleResource;
  version: AppleResource | null;
  localizations: Map<string, AppleResource>;
}

/**
 * Every custom product page of the app, keyed by name.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-appcustomproductpages
 */
export async function listCustomProductPages(
  client: AppleRequestClient,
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

      if (pageName != null) {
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
export async function getLiveCustomProductPage(
  client: AppleRequestClient,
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

  if (version != null) {
    localizations = await listVersionLocalizations(client, version.id);
  }

  return { page, version, localizations };
}

/**
 * The localizations of one page version, keyed by locale.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-appcustomproductpageversions-_id_-appcustomproductpagelocalizations
 */
async function listVersionLocalizations(
  client: AppleRequestClient,
  versionId: string,
): Promise<Map<string, AppleResource>> {
  const localizationsDocument = await client.request(
    'GET',
    `/appCustomProductPageVersions/${versionId}/appCustomProductPageLocalizations?fields[appCustomProductPageLocalizations]=locale,promotionalText&limit=200`,
  );
  const liveLocalizations = new Map<string, AppleResource>();

  for (const liveLocalization of pickResources(localizationsDocument)) {
    const locale = pickAttribute(liveLocalization, 'locale');

    if (locale != null) {
      liveLocalizations.set(locale, liveLocalization);
    }
  }

  return liveLocalizations;
}
