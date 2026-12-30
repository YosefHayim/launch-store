import { fitsDigitShape } from '#src/character-checks';
import {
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

export const APP_EVENT_LOCALIZATION_FIELDS = [
  'name',
  'shortDescription',
  'longDescription',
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

export function parseAppleAppEvents(candidate: unknown): AppleAppEvents | undefined {
  if (candidate == null) {
    return undefined;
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

  if (fields['priority'] != null) {
    appEvent.priority = requireChoice(
      fields['priority'],
      APP_EVENT_PRIORITIES,
      `${label}.priority`,
    );
  }

  if (fields['deepLink'] != null) {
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
  const timeZoneOffset = dateTime.slice(-'+00:00'.length);
  const hasTimeZone =
    dateTime.endsWith('Z') ||
    fitsDigitShape(timeZoneOffset, '+00:00') ||
    fitsDigitShape(timeZoneOffset, '-00:00');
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

  if (Object.keys(localizations).length == 0) {
    throw new Error(`${label} must have at least one locale.`);
  }

  return localizations;
}
