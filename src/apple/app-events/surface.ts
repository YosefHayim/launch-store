// In-app events that launch keeps in line with ios.appEvents in launch.config.ts.
// Each event is keyed by its reference name. launch creates a missing event as a
// draft and sets its name and descriptions per locale. It edits an event only while
// it is a draft or rejected, because Apple limits what can change once an event is in
// review or approved. launch never deletes an event or a locale, and event media and
// the review submission stay in App Store Connect.

import { findApp } from '#src/apple/apps';
import { pickAttribute, type AppleResource } from '#src/apple/documents';
import type { ManualBlocker } from '#src/preflight/manual-blockers';
import type { LaunchSettings } from '#src/settings/launch-settings';
import {
  joinChangedFields,
  type StoreAccess,
  type StoreChange,
  type StoreSurface,
  type SurfacePlan,
} from '#src/store-sync/store-surface';
import { listAppEvents, listEventLocalizations } from '#src/apple/app-events/live-state';
import { type AppEventWrite, saveAppEvent } from '#src/apple/app-events/save';
import { listEventFieldChanges, listLocalizationChanges } from '#src/apple/app-events/changes';

const MANAGE_EVENTS_DOC_URL =
  'https://developer.apple.com/help/app-store-connect/offer-in-app-events/manage-events';

/** The event states in which every field can still change; see MANAGE_EVENTS_DOC_URL. */
const EDITABLE_EVENT_STATES = ['DRAFT', 'REJECTED'];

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
  const app = await findApp(client, iosApp.bundleId);
  const liveEvents = await listAppEvents(client, app.id);
  const changes: StoreChange[] = [];
  const manualBlockers: ManualBlocker[] = [];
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
      const changedFields = joinChangedFields([...eventChanges, ...localizationChanges]);

      manualBlockers.push({
        code: 'APPLE_EVENT_LOCKED',
        store: 'apple',
        label: `The in-app event "${referenceName}" is locked`,
        detail: `It is ${String(liveEventStatus)}, and Apple limits what can change once an event is in review or approved. Change it in App Store Connect. Not sent: ${changedFields}.`,
        url: 'https://appstoreconnect.apple.com/apps',
        source: MANAGE_EVENTS_DOC_URL,
        leavesOut: 'item',
      });

      continue;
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
    manualBlockers,
    applyChanges,
  };
}
