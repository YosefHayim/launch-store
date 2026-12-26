import { pickAttribute, pickCreatedResource, type AppleResource } from '#src/apple/documents';
import type { AppleRequestClient } from '#src/apple/client';
import {
  type AppleAppEvent,
  type AppEventLocalization,
  APP_EVENT_LOCALIZATION_FIELDS,
} from '#src/apple/app-events/settings';
import { listEventLocalizations } from '#src/apple/app-events/live-state';

/** One event to create or update, with what App Store Connect has now. */
export interface AppEventWrite {
  referenceName: string;
  plannedEvent: AppleAppEvent;
  liveEvent: AppleResource | null;
  liveLocalizations: Map<string, AppleResource>;
  isEventChanged: boolean;
}

/**
 * Creates a missing event or updates a changed one, then saves its localizations.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-appevents
 * @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-appevents-_id_
 */
export async function saveAppEvent(
  client: AppleRequestClient,
  appId: string,
  eventWrite: AppEventWrite,
): Promise<void> {
  const { referenceName, plannedEvent, liveEvent, isEventChanged } = eventWrite;
  const eventAttributes = createEventAttributes(plannedEvent);
  let eventId: string;
  let liveLocalizations = eventWrite.liveLocalizations;

  if (liveEvent != null) {
    eventId = liveEvent.id;

    if (isEventChanged) {
      await client.request('PATCH', `/appEvents/${eventId}`, {
        data: { type: 'appEvents', id: eventId, attributes: eventAttributes },
      });
    }
  } else {
    const createdDocument = await client.request('POST', '/appEvents', {
      data: {
        type: 'appEvents',
        attributes: { referenceName, ...eventAttributes },
        relationships: { app: { data: { type: 'apps', id: appId } } },
      },
    });

    eventId = pickCreatedResource(createdDocument).id;
    // Apple may add a localization for the primary locale itself, so read what the new event has.
    liveLocalizations = await listEventLocalizations(client, eventId);
  }

  for (const [locale, plannedLocalization] of Object.entries(plannedEvent.localizations)) {
    // biome-ignore lint/performance/noAwaitInLoops: one locale at a time keeps a failure easy to trace.
    await saveEventLocalization({
      client,
      eventId,
      locale,
      plannedLocalization,
      liveLocalizations,
    });
  }
}

/** The event attributes to send; a field left out of the settings file is not sent. */
function createEventAttributes(plannedEvent: AppleAppEvent): Record<string, unknown> {
  const eventAttributes: Record<string, unknown> = {
    badge: plannedEvent.badge,
    purpose: plannedEvent.purpose,
    territorySchedules: plannedEvent.territorySchedules,
  };
  const plannedPriority = plannedEvent.priority;

  if (plannedPriority != null) {
    eventAttributes['priority'] = plannedPriority;
  }

  const plannedDeepLink = plannedEvent.deepLink;

  if (plannedDeepLink != null) {
    eventAttributes['deepLink'] = plannedDeepLink;
  }

  return eventAttributes;
}

interface SaveEventLocalizationOptions {
  client: AppleRequestClient;
  eventId: string;
  locale: string;
  plannedLocalization: AppEventLocalization;
  liveLocalizations: Map<string, AppleResource>;
}

/**
 * Creates a missing localization or updates a changed one.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-appeventlocalizations
 * @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-appeventlocalizations-_id_
 */
async function saveEventLocalization({
  client,
  eventId,
  locale,
  plannedLocalization,
  liveLocalizations,
}: SaveEventLocalizationOptions): Promise<void> {
  const { name, shortDescription, longDescription } = plannedLocalization;
  const liveLocalization = liveLocalizations.get(locale);

  if (liveLocalization != null) {
    const isLocalizationChanged = APP_EVENT_LOCALIZATION_FIELDS.some(
      function isLocalizationFieldChanged(fieldName) {
        return plannedLocalization[fieldName] != pickAttribute(liveLocalization, fieldName);
      },
    );

    if (isLocalizationChanged) {
      await client.request('PATCH', `/appEventLocalizations/${liveLocalization.id}`, {
        data: {
          type: 'appEventLocalizations',
          id: liveLocalization.id,
          attributes: { name, shortDescription, longDescription },
        },
      });
    }

    return;
  }

  await client.request('POST', '/appEventLocalizations', {
    data: {
      type: 'appEventLocalizations',
      attributes: { locale, name, shortDescription, longDescription },
      relationships: { appEvent: { data: { type: 'appEvents', id: eventId } } },
    },
  });
}
