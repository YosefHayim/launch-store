import { mapByAttribute, type AppleResource } from '#src/apple/connection/documents';
import { type AppleRequestClient, listAllAppleResources } from '#src/apple/connection/client';

/**
 * Every in-app event of the app, keyed by reference name.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-appevents
 */
export async function listAppEvents(
  client: AppleRequestClient,
  appId: string,
): Promise<Map<string, AppleResource>> {
  const listedEvents = await listAllAppleResources(
    client,
    `/apps/${appId}/appEvents?fields[appEvents]=referenceName,badge,eventState,deepLink,priority,purpose,territorySchedules&limit=200`,
  );

  return mapByAttribute(listedEvents, 'referenceName');
}

/**
 * The localizations of one event, keyed by locale.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-appevents-_id_-localizations
 */
export async function listEventLocalizations(
  client: AppleRequestClient,
  eventId: string,
): Promise<Map<string, AppleResource>> {
  const listedLocalizations = await listAllAppleResources(
    client,
    `/appEvents/${eventId}/localizations?fields[appEventLocalizations]=locale,name,shortDescription,longDescription&limit=200`,
  );

  return mapByAttribute(listedLocalizations, 'locale');
}
