// In-app events that launch keeps in line with ios.appEvents in launch.config.ts.
// Each event is keyed by its reference name. launch creates a missing event as a
// draft and sets its name and descriptions per locale. It edits an event only while
// it is a draft or rejected, because Apple limits what can change once an event is in
// review or approved. launch never deletes an event or a locale, and event media and
// the review submission stay in App Store Connect.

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
import {
  pickString,
  requireChoice,
  requireFields,
  requireKnownFields,
  requireString,
  requireStringList,
} from '#src/unknown-fields';

const APPLE_APP_EVENTS_LABEL = 'ios.appEvents';

const APP_EVENT_FIELDS = [
  'badge',
  'purpose',
  'priority',
  'deepLink',
  'territorySchedules',
  'localizations',
] as const;

const APP_EVENT_SCHEDULE_FIELDS = [
  'territories',
  'publishStart',
  'eventStart',
  'eventEnd',
] as const;

const APP_EVENT_LOCALIZATION_FIELDS = ['name', 'shortDescription', 'longDescription'] as const;

/** The event fields a plan compares, besides the localizations. */
const COMPARED_EVENT_FIELDS = [
  'badge',
  'purpose',
  'priority',
  'deepLink',
  'territorySchedules',
] as const;

/** @see https://developer.apple.com/documentation/appstoreconnectapi/appevent/attributes-data.dictionary */
const APP_EVENT_BADGES = [
  'LIVE_EVENT',
  'PREMIERE',
  'CHALLENGE',
  'COMPETITION',
  'NEW_SEASON',
  'MAJOR_UPDATE',
  'SPECIAL_EVENT',
] as const;

const APP_EVENT_PURPOSES = [
  'APPROPRIATE_FOR_ALL_USERS',
  'ATTRACT_NEW_USERS',
  'KEEP_ACTIVE_USERS_INFORMED',
  'BRING_BACK_LAPSED_USERS',
] as const;

const APP_EVENT_PRIORITIES = ['HIGH', 'NORMAL'] as const;

/**
 * The event states in which every field can still change.
 * @see https://developer.apple.com/help/app-store-connect/offer-in-app-events/manage-events
 */
const EDITABLE_EVENT_STATES = ['DRAFT', 'REJECTED'];

export type AppEventBadge = (typeof APP_EVENT_BADGES)[number];

export type AppEventPurpose = (typeof APP_EVENT_PURPOSES)[number];

export type AppEventPriority = (typeof APP_EVENT_PRIORITIES)[number];

/** When the event shows and runs in some territories, as dates with a time zone. */
export interface AppEventSchedule {
  territories: string[];
  publishStart: string;
  eventStart: string;
  eventEnd: string;
}

/** The event card text in one locale. */
export interface AppEventLocalization {
  name: string;
  shortDescription: string;
  longDescription: string;
}

/** Each locale, such as en-US, with its event card text. */
export type AppEventLocalizations = Record<string, AppEventLocalization>;

export interface AppleAppEvent {
  badge: AppEventBadge;
  purpose: AppEventPurpose;
  priority?: AppEventPriority;
  deepLink?: string;
  territorySchedules: AppEventSchedule[];
  localizations: AppEventLocalizations;
}

/** Each in-app event keyed by its reference name. */
export type AppleAppEvents = Record<string, AppleAppEvent>;

type ComparedEventField = (typeof COMPARED_EVENT_FIELDS)[number];

/** Each compared event field as the text a plan shows, or null when it is not set. */
type AppEventLabels = Record<ComparedEventField, string | null>;

/** One event to create or update, with what App Store Connect has now. */
interface AppEventWrite {
  referenceName: string;
  plannedEvent: AppleAppEvent;
  liveEvent: AppleResource | null;
  liveLocalizations: Map<string, AppleResource>;
  isEventChanged: boolean;
}

export function parseAppleAppEvents(candidate: unknown): AppleAppEvents | null {
  const isMissing = candidate == null;

  if (isMissing) {
    return null;
  }

  const fields = requireFields(candidate, APPLE_APP_EVENTS_LABEL);
  const appEvents: AppleAppEvents = {};

  for (const [referenceName, eventCandidate] of Object.entries(fields)) {
    appEvents[referenceName] = parseAppEvent(
      eventCandidate,
      `${APPLE_APP_EVENTS_LABEL}.${referenceName}`,
    );
  }

  return appEvents;
}

function parseAppEvent(candidate: unknown, label: string): AppleAppEvent {
  const fields = requireKnownFields(candidate, APP_EVENT_FIELDS, label);
  const appEvent: AppleAppEvent = {
    badge: requireChoice(fields['badge'], APP_EVENT_BADGES, `${label}.badge`),
    purpose: requireChoice(fields['purpose'], APP_EVENT_PURPOSES, `${label}.purpose`),
    territorySchedules: parseSchedules(fields['territorySchedules'], `${label}.territorySchedules`),
    localizations: parseLocalizations(fields['localizations'], `${label}.localizations`),
  };
  const hasPriority = fields['priority'] != null;

  if (hasPriority) {
    appEvent.priority = requireChoice(
      fields['priority'],
      APP_EVENT_PRIORITIES,
      `${label}.priority`,
    );
  }

  const hasDeepLink = fields['deepLink'] != null;

  if (hasDeepLink) {
    appEvent.deepLink = requireString(fields, 'deepLink', `${label}.deepLink`);
  }

  return appEvent;
}

function parseSchedules(candidate: unknown, label: string): AppEventSchedule[] {
  const isFilledList = Array.isArray(candidate) && candidate.length > 0;

  if (!isFilledList) {
    throw new Error(`${label} must list at least one schedule.`);
  }

  const listedSchedules: unknown[] = candidate;

  return listedSchedules.map(function parseSchedule(scheduleCandidate, position) {
    const scheduleLabel = `${label}[${position}]`;
    const fields = requireKnownFields(scheduleCandidate, APP_EVENT_SCHEDULE_FIELDS, scheduleLabel);

    return {
      territories: requireStringList(fields['territories'], `${scheduleLabel}.territories`),
      publishStart: requireDateTime(fields, 'publishStart', scheduleLabel),
      eventStart: requireDateTime(fields, 'eventStart', scheduleLabel),
      eventEnd: requireDateTime(fields, 'eventEnd', scheduleLabel),
    };
  });
}

/** Reads a date and time with a time zone, so the event starts when the settings file says. */
function requireDateTime(fields: Record<string, unknown>, name: string, label: string): string {
  const dateTime = requireString(fields, name, `${label}.${name}`);
  // Ends in Z or in an offset such as +02:00.
  const hasTimeZone = /(Z|[+-]\d{2}:\d{2})$/.test(dateTime);
  const isDateTime = hasTimeZone && !Number.isNaN(Date.parse(dateTime));

  if (!isDateTime) {
    throw new Error(`${label}.${name} must be a date and time such as 2027-06-01T09:00:00Z.`);
  }

  return dateTime;
}

function parseLocalizations(candidate: unknown, label: string): AppEventLocalizations {
  const fields = requireFields(candidate, label);
  const localizations: AppEventLocalizations = {};

  for (const [locale, localizationCandidate] of Object.entries(fields)) {
    const localeLabel = `${label}.${locale}`;
    const localizationFields = requireKnownFields(
      localizationCandidate,
      APP_EVENT_LOCALIZATION_FIELDS,
      localeLabel,
    );

    localizations[locale] = {
      name: requireString(localizationFields, 'name', `${localeLabel}.name`),
      shortDescription: requireString(
        localizationFields,
        'shortDescription',
        `${localeLabel}.shortDescription`,
      ),
      longDescription: requireString(
        localizationFields,
        'longDescription',
        `${localeLabel}.longDescription`,
      ),
    };
  }

  const hasNoLocales = Object.keys(localizations).length == 0;

  if (hasNoLocales) {
    throw new Error(`${label} must have at least one locale.`);
  }

  return localizations;
}

export const appleAppEventsSurface: StoreSurface = {
  name: 'in-app events',
  store: 'apple',
  planChanges: planAppleAppEvents,
};

async function planAppleAppEvents(
  settings: LaunchSettings,
  storeAccess: StoreAccess,
): Promise<SurfacePlan | null> {
  const iosApp = settings.ios;
  const plannedEvents = iosApp?.appEvents;
  const hasNoPlannedEvents = iosApp == null || plannedEvents == null;

  if (hasNoPlannedEvents) {
    return null;
  }

  const client = await storeAccess.getAppleClient();
  const app = await client.findApp(iosApp.bundleId);
  const liveEvents = await listAppEvents(client, app.id);
  const changes: StoreChange[] = [];
  const eventWrites: AppEventWrite[] = [];

  for (const [referenceName, plannedEvent] of Object.entries(plannedEvents)) {
    const liveEvent = liveEvents.get(referenceName) ?? null;
    let liveLocalizations = new Map<string, AppleResource>();
    const hasLiveEvent = liveEvent != null;

    if (hasLiveEvent) {
      // biome-ignore lint/performance/noAwaitInLoops: one event at a time keeps a failure easy to trace.
      liveLocalizations = await listEventLocalizations(client, liveEvent.id);
    }

    const eventChanges = listEventFieldChanges(referenceName, plannedEvent, liveEvent);
    const localizationChanges = listLocalizationChanges(
      referenceName,
      plannedEvent.localizations,
      liveLocalizations,
    );
    const hasNoEventChanges = eventChanges.length == 0 && localizationChanges.length == 0;

    if (hasNoEventChanges) {
      continue;
    }

    const liveEventStatus = pickAttribute(liveEvent, 'eventState');
    const isLockedEvent =
      hasLiveEvent &&
      !EDITABLE_EVENT_STATES.some(function isLiveEventState(editableStatus) {
        return editableStatus == liveEventStatus;
      });

    if (isLockedEvent) {
      throw new Error(
        `The in-app event "${referenceName}" is ${String(liveEventStatus)}, and Apple limits what can change once an event is in review or approved. Change it in App Store Connect, then run sync again.`,
      );
    }

    changes.push(...eventChanges, ...localizationChanges);
    eventWrites.push({
      referenceName,
      plannedEvent,
      liveEvent,
      liveLocalizations,
      isEventChanged: eventChanges.length > 0,
    });
  }

  async function applyChanges(): Promise<void> {
    for (const eventWrite of eventWrites) {
      // biome-ignore lint/performance/noAwaitInLoops: one event at a time keeps a failure easy to trace.
      await saveAppEvent(client, app.id, eventWrite);
    }
  }

  return {
    surface: appleAppEventsSurface.name,
    store: appleAppEventsSurface.store,
    changes,
    manualBlockers: [],
    applyChanges,
  };
}

function listEventFieldChanges(
  referenceName: string,
  plannedEvent: AppleAppEvent,
  liveEvent: AppleResource | null,
): StoreChange[] {
  const plannedLabels = createPlannedEventLabels(plannedEvent);
  let liveLabels: AppEventLabels | null = null;
  const hasLiveEvent = liveEvent != null;

  if (hasLiveEvent) {
    liveLabels = pickLiveEventLabels(liveEvent);
  }

  const changes: StoreChange[] = [];

  for (const fieldName of COMPARED_EVENT_FIELDS) {
    const planned = plannedLabels[fieldName];
    const live = liveLabels?.[fieldName] ?? null;
    // A field left out of the settings file keeps its store value.
    const isChanged = planned != null && planned != live;

    if (isChanged) {
      changes.push({ field: `${referenceName}.${fieldName}`, live, planned });
    }
  }

  return changes;
}

function listLocalizationChanges(
  referenceName: string,
  plannedLocalizations: AppEventLocalizations,
  liveLocalizations: Map<string, AppleResource>,
): StoreChange[] {
  const changes: StoreChange[] = [];

  for (const [locale, plannedLocalization] of Object.entries(plannedLocalizations)) {
    const liveLocalization = liveLocalizations.get(locale);

    for (const fieldName of APP_EVENT_LOCALIZATION_FIELDS) {
      const planned = plannedLocalization[fieldName];
      const live = pickAttribute(liveLocalization, fieldName);
      const isChanged = planned != live;

      if (isChanged) {
        changes.push({
          field: `${referenceName}.localizations.${locale}.${fieldName}`,
          live,
          planned,
        });
      }
    }
  }

  return changes;
}

function createPlannedEventLabels(plannedEvent: AppleAppEvent): AppEventLabels {
  const scheduleLabels = plannedEvent.territorySchedules.map(
    function createPlannedScheduleLabel(schedule) {
      return createScheduleLabel(schedule.territories, [
        schedule.publishStart,
        schedule.eventStart,
        schedule.eventEnd,
      ]);
    },
  );

  return {
    badge: plannedEvent.badge,
    purpose: plannedEvent.purpose,
    priority: plannedEvent.priority ?? null,
    deepLink: plannedEvent.deepLink ?? null,
    territorySchedules: joinScheduleLabels(scheduleLabels),
  };
}

function pickLiveEventLabels(liveEvent: AppleResource): AppEventLabels {
  const liveSchedules = liveEvent.attributes?.['territorySchedules'];
  const scheduleLabels: string[] = [];
  const hasLiveSchedules = Array.isArray(liveSchedules);

  if (hasLiveSchedules) {
    const listedSchedules: unknown[] = liveSchedules;

    for (const scheduleCandidate of listedSchedules) {
      const fields = requireFields(scheduleCandidate, 'App Store Connect territory schedule');
      const liveTerritories = fields['territories'];
      let territories: string[] = [];
      const hasTerritories = Array.isArray(liveTerritories);

      if (hasTerritories) {
        territories = requireStringList(liveTerritories, 'App Store Connect territories');
      }

      scheduleLabels.push(
        createScheduleLabel(territories, [
          pickString(fields, 'publishStart'),
          pickString(fields, 'eventStart'),
          pickString(fields, 'eventEnd'),
        ]),
      );
    }
  }

  return {
    badge: pickAttribute(liveEvent, 'badge'),
    purpose: pickAttribute(liveEvent, 'purpose'),
    priority: pickAttribute(liveEvent, 'priority'),
    deepLink: pickAttribute(liveEvent, 'deepLink'),
    territorySchedules: joinScheduleLabels(scheduleLabels),
  };
}

/**
 * One schedule as text, such as "GBR,USA: publish 2027-06-01T09:00:00.000Z, start ..., end ...".
 * Dates are written in UTC so the same moment reads the same from both sides.
 */
function createScheduleLabel(
  territories: readonly string[],
  [publishStart, eventStart, eventEnd]: readonly (string | null)[],
): string {
  const territoryList = [...territories].sort().join(',');

  return `${territoryList}: publish ${createUtcLabel(publishStart)}, start ${createUtcLabel(eventStart)}, end ${createUtcLabel(eventEnd)}`;
}

function createUtcLabel(dateTime: string | null | undefined): string {
  const hasNoDateTime = dateTime == null;

  if (hasNoDateTime) {
    return 'none';
  }

  return new Date(dateTime).toISOString();
}

/** All schedules in one sorted line, or null when there are none. */
function joinScheduleLabels(scheduleLabels: string[]): string | null {
  const hasNoSchedules = scheduleLabels.length == 0;

  if (hasNoSchedules) {
    return null;
  }

  return [...scheduleLabels].sort().join('; ');
}

/**
 * Every in-app event of the app, keyed by reference name.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-appevents
 */
async function listAppEvents(
  client: AppleReleaseClient,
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
      const hasReferenceName = referenceName != null;

      if (hasReferenceName) {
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
async function listEventLocalizations(
  client: AppleReleaseClient,
  eventId: string,
): Promise<Map<string, AppleResource>> {
  const localizationsDocument = await client.request(
    'GET',
    `/appEvents/${eventId}/localizations?fields[appEventLocalizations]=locale,name,shortDescription,longDescription&limit=200`,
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
 * Creates a missing event or updates a changed one, then saves its localizations.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-appevents
 * @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-appevents-_id_
 */
async function saveAppEvent(
  client: AppleReleaseClient,
  appId: string,
  eventWrite: AppEventWrite,
): Promise<void> {
  const { referenceName, plannedEvent, liveEvent, isEventChanged } = eventWrite;
  const eventAttributes = createEventAttributes(plannedEvent);
  let eventId: string;
  let liveLocalizations = eventWrite.liveLocalizations;
  const hasLiveEvent = liveEvent != null;

  if (hasLiveEvent) {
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
    await saveEventLocalization(client, eventId, locale, plannedLocalization, liveLocalizations);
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
  const hasPriority = plannedPriority != null;

  if (hasPriority) {
    eventAttributes['priority'] = plannedPriority;
  }

  const plannedDeepLink = plannedEvent.deepLink;
  const hasDeepLink = plannedDeepLink != null;

  if (hasDeepLink) {
    eventAttributes['deepLink'] = plannedDeepLink;
  }

  return eventAttributes;
}

/**
 * Creates a missing localization or updates a changed one.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-appeventlocalizations
 * @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-appeventlocalizations-_id_
 */
async function saveEventLocalization(
  client: AppleReleaseClient,
  eventId: string,
  locale: string,
  plannedLocalization: AppEventLocalization,
  liveLocalizations: Map<string, AppleResource>,
): Promise<void> {
  const { name, shortDescription, longDescription } = plannedLocalization;
  const liveLocalization = liveLocalizations.get(locale);
  const hasLiveLocalization = liveLocalization != null;

  if (hasLiveLocalization) {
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
