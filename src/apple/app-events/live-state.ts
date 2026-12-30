import { pickAttribute, type AppleResource } from '#src/apple/documents';
import { type AppleRequestClient, listAllAppleResources } from '#src/apple/client';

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
  const liveEvents = new Map<string, AppleResource>();

  for (const liveEvent of listedEvents) {
    const referenceName = pickAttribute(liveEvent, 'referenceName');

    if (referenceName != null) {
      liveEvents.set(referenceName, liveEvent);
    }
  }

  return liveEvents;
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
  const liveLocalizations = new Map<string, AppleResource>();

  for (const liveLocalization of listedLocalizations) {
    const locale = pickAttribute(liveLocalization, 'locale');

    if (locale != null) {
      liveLocalizations.set(locale, liveLocalization);
    }
  }

  return liveLocalizations;
}
