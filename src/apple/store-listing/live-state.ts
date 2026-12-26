import { pickAttribute, pickResources, type AppleResource } from '#src/apple/documents';
import type { AppleRequestClient } from '#src/apple/client';

/** Both list endpoints allow at most 200 localizations per page. */
const LOCALIZATION_PAGE_SIZE = 200;

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-appinfos-_id_-appinfolocalizations */
export function listAppInfoLocalizations(
  client: AppleRequestClient,
  appInfoId: string,
): Promise<Map<string, AppleResource>> {
  return listLocalizationsByLocale(
    client,
    `/appInfos/${appInfoId}/appInfoLocalizations?limit=${LOCALIZATION_PAGE_SIZE}`,
  );
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-appstoreversions-_id_-appstoreversionlocalizations */
export async function listVersionLocalizations(
  client: AppleRequestClient,
  versionId: string | null,
): Promise<Map<string, AppleResource>> {
  // ensureVersion creates the version during apply; until then it has no localizations.
  if (versionId == null) {
    return new Map();
  }

  return listLocalizationsByLocale(
    client,
    `/appStoreVersions/${versionId}/appStoreVersionLocalizations?limit=${LOCALIZATION_PAGE_SIZE}`,
  );
}

async function listLocalizationsByLocale(
  client: AppleRequestClient,
  path: string,
): Promise<Map<string, AppleResource>> {
  const localizationsDocument = await client.request('GET', path);
  const localizationsByLocale = new Map<string, AppleResource>();

  for (const localization of pickResources(localizationsDocument)) {
    const locale = pickAttribute(localization, 'locale');

    if (locale != null) {
      localizationsByLocale.set(locale, localization);
    }
  }

  return localizationsByLocale;
}
