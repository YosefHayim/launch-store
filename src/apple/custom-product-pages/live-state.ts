import { mapByAttribute, pickAttribute, type AppleResource } from '#src/apple/connection/documents';
import { type AppleRequestClient, listAllAppleResources } from '#src/apple/connection/client';

/**
 * The page version states in which the deep link and text can still change. Apple has no
 * DEVELOPER_REJECTED for a page, so the list is shorter than the one of an app version.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/appcustomproductpageversion/attributes-data.dictionary
 */
export const EDITABLE_PAGE_STATES = ['PREPARE_FOR_SUBMISSION', 'REJECTED'];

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
  const listedProductPages = await listAllAppleResources(
    client,
    `/apps/${appId}/appCustomProductPages?fields[appCustomProductPages]=name,visible&limit=200`,
  );

  return mapByAttribute(listedProductPages, 'name');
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
  const liveVersions = await listAllAppleResources(
    client,
    `/appCustomProductPages/${page.id}/appCustomProductPageVersions?fields[appCustomProductPageVersions]=version,state,deepLink&limit=200`,
  );
  const editableVersion = liveVersions.find(function isEditableVersion(liveVersion) {
    return EDITABLE_PAGE_STATES.some(function isLiveVersionState(editableStatus) {
      return editableStatus == pickAttribute(liveVersion, 'state');
    });
  });
  const currentVersion = liveVersions.find(function isCurrentVersion(liveVersion) {
    return pickAttribute(liveVersion, 'state') != REPLACED_VERSION_STATUS;
  });
  const version = editableVersion ?? currentVersion ?? null;
  let localizations = new Map<string, AppleResource>();

  if (version != null) {
    localizations = await listPageLocalizations(client, version.id);
  }

  return { page, version, localizations };
}

/**
 * The localizations of one page version, keyed by locale.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-appcustomproductpageversions-_id_-appcustomproductpagelocalizations
 */
async function listPageLocalizations(
  client: AppleRequestClient,
  versionId: string,
): Promise<Map<string, AppleResource>> {
  const listedLocalizations = await listAllAppleResources(
    client,
    `/appCustomProductPageVersions/${versionId}/appCustomProductPageLocalizations?fields[appCustomProductPageLocalizations]=locale,promotionalText&limit=200`,
  );

  return mapByAttribute(listedLocalizations, 'locale');
}
