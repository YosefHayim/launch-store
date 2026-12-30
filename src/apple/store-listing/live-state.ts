import { mapByAttribute, type AppleResource } from '#src/apple/connection/documents';
import { type AppleRequestClient, listAllAppleResources } from '#src/apple/connection/client';

/** The list endpoint allows at most 200 localizations per page. */
const LOCALIZATION_PAGE_SIZE = 200;

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-appinfos-_id_-appinfolocalizations */
export async function listAppInfoLocalizations(
  client: AppleRequestClient,
  appInfoId: string,
): Promise<Map<string, AppleResource>> {
  const localizations = await listAllAppleResources(
    client,
    `/appInfos/${appInfoId}/appInfoLocalizations?limit=${LOCALIZATION_PAGE_SIZE}`,
  );

  return mapByAttribute(localizations, 'locale');
}
