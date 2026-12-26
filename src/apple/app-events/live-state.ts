import {
  pickAttribute,
  pickNextPageUrl,
  pickResources,
  type AppleResource,
} from '#src/apple/documents';
import type { AppleRequestClient } from '#src/apple/client';

/**
 * Every in-app event of the app, keyed by reference name.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-appevents
 */
export async function listAppEvents(
  client: AppleRequestClient,
  appId: string,
): Promise<Map<string, AppleResource>> {
  const liveEvents = new Map<string, AppleResource>();
  let pageUrl: string | null =
    `/apps/${appId}/appEvents?fields[appEvents]=referenceName,badge,eventState,deepLink,priority,purpose,territorySchedules&limit=200`;

  while (pageUrl != null) {
    // biome-ignore lint/performance/noAwaitInLoops: each page names the next one.
    const pageDocument = await client.request('GET', pageUrl);

    for (const liveEvent of pickResources(pageDocument)) {
      const referenceName = pickAttribute(liveEvent, 'referenceName');

      if (referenceName != null) {
        liveEvents.set(referenceName, liveEvent);
      }
    }

    pageUrl = pickNextPageUrl(pageDocument);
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
  const localizationsDocument = await client.request(
    'GET',
    `/appEvents/${eventId}/localizations?fields[appEventLocalizations]=locale,name,shortDescription,longDescription&limit=200`,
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
