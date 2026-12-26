import { pickAttribute } from '#src/apple/documents';
import type { StoreChange } from '#src/store-sync/store-surface';
import type { AppleAppClip } from '#src/apple/app-clips/settings';
import type { LiveAppClipExperience } from '#src/apple/app-clips/live-state';

/** Where the App Clip card is written: the App Clip and the version it is released with. */
export interface AppClipWrite {
  appClipId: string;
  versionId: string;
  plannedAppClip: AppleAppClip;
  liveExperience: LiveAppClipExperience;
}

export function listAppClipChanges(
  plannedAppClip: AppleAppClip,
  liveExperience: LiveAppClipExperience,
): StoreChange[] {
  const changes: StoreChange[] = [];
  const plannedAction = plannedAppClip.action ?? null;
  const liveAction = pickAttribute(liveExperience.experience, 'action');
  // A field left out of the settings file keeps its store value.
  const isActionChanged = plannedAction != null && plannedAction != liveAction;

  if (isActionChanged) {
    changes.push({ field: 'action', live: liveAction, planned: plannedAction });
  }

  for (const [locale, plannedLocalization] of Object.entries(plannedAppClip.localizations)) {
    const planned = plannedLocalization.subtitle;
    const live = pickAttribute(liveExperience.localizations.get(locale), 'subtitle');

    if (planned != live) {
      changes.push({ field: `localizations.${locale}.subtitle`, live, planned });
    }
  }

  return changes;
}
