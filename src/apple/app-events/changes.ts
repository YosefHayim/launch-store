import { pickAttribute, type AppleResource } from '#src/apple/connection/documents';
import type { StoreChange } from '#src/store-sync/store-surface';
import { pickString, requireFields, requireStringList } from '#src/unknown-fields';
import {
  type AppleAppEvent,
  type AppEventLocalization,
  type AppEventLocalizations,
  APP_EVENT_LOCALIZATION_FIELDS,
} from '#src/apple/app-events/settings';

/** The event fields a plan compares, besides the localizations. */
const COMPARED_EVENT_FIELDS = [
  'badge',
  'purpose',
  'priority',
  'deepLink',
  'territorySchedules',
] as const;

type ComparedEventField = (typeof COMPARED_EVENT_FIELDS)[number];

/** Each compared event field as the text a plan shows, or null when it is not set. */
type AppEventLabels = Record<ComparedEventField, string | null>;

export function listEventFieldChanges(
  referenceName: string,
  plannedEvent: AppleAppEvent,
  liveEvent: AppleResource | null,
): StoreChange[] {
  const plannedLabels = createPlannedEventLabels(plannedEvent);
  let liveLabels: AppEventLabels | null = null;

  if (liveEvent != null) {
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

interface ChangedEventLocalization {
  locale: string;
  plannedLocalization: AppEventLocalization;
  liveLocalization: AppleResource | null;
}

/** What the plan shows, and the changed localizations to save. */
export interface EventLocalizationChanges {
  changes: StoreChange[];
  changedLocalizations: ChangedEventLocalization[];
}

export function findLocalizationChanges(
  referenceName: string,
  plannedLocalizations: AppEventLocalizations,
  liveLocalizations: Map<string, AppleResource>,
): EventLocalizationChanges {
  const changes: StoreChange[] = [];
  const changedLocalizations: ChangedEventLocalization[] = [];

  for (const [locale, plannedLocalization] of Object.entries(plannedLocalizations)) {
    const liveLocalization = liveLocalizations.get(locale) ?? null;
    let isLocalizationChanged = false;

    for (const fieldName of APP_EVENT_LOCALIZATION_FIELDS) {
      const planned = plannedLocalization[fieldName];
      const live = pickAttribute(liveLocalization, fieldName);

      if (planned != live) {
        changes.push({
          field: `${referenceName}.localizations.${locale}.${fieldName}`,
          live,
          planned,
        });
        isLocalizationChanged = true;
      }
    }

    if (isLocalizationChanged) {
      changedLocalizations.push({ locale, plannedLocalization, liveLocalization });
    }
  }

  return { changes, changedLocalizations };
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

  if (Array.isArray(liveSchedules)) {
    const listedSchedules: unknown[] = liveSchedules;

    for (const scheduleCandidate of listedSchedules) {
      const fields = requireFields(scheduleCandidate, 'App Store Connect territory schedule');
      const liveTerritories = fields['territories'];
      let territories: string[] = [];

      if (Array.isArray(liveTerritories)) {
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
  if (dateTime == null) {
    return 'none';
  }

  return new Date(dateTime).toISOString();
}

/** All schedules in one sorted line, or null when there are none. */
function joinScheduleLabels(scheduleLabels: string[]): string | null {
  if (scheduleLabels.length == 0) {
    return null;
  }

  return [...scheduleLabels].sort().join('; ');
}
