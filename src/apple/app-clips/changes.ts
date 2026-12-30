import { pickAttribute, type AppleResource } from '#src/apple/connection/documents';
import type { StoreChange } from '#src/store-sync/store-surface';
import type { AppleAppClip } from '#src/apple/app-clips/settings';
import type { LiveAppClipExperience } from '#src/apple/app-clips/live-state';

interface ChangedSubtitle {
  locale: string;
  subtitle: string;
  liveLocalization: AppleResource | null;
}

/** What the plan shows, and the same changes in the shape the save sends. */
export interface AppClipChanges {
  changes: StoreChange[];
  /** The action to set, or null when it stays as it is. */
  changedAction: string | null;
  changedSubtitles: ChangedSubtitle[];
}

export function findAppClipChanges(
  plannedAppClip: AppleAppClip,
  liveExperience: LiveAppClipExperience,
): AppClipChanges {
  const changes: StoreChange[] = [];
  const changedSubtitles: ChangedSubtitle[] = [];
  const plannedAction = plannedAppClip.action;
  const liveAction = pickAttribute(liveExperience.experience, 'action');
  let changedAction: string | null = null;

  // A field left out of the settings file keeps its store value.
  if (plannedAction != null && plannedAction != liveAction) {
    changes.push({ field: 'action', live: liveAction, planned: plannedAction });
    changedAction = plannedAction;
  }

  for (const [locale, plannedLocalization] of Object.entries(plannedAppClip.localizations)) {
    const planned = plannedLocalization.subtitle;
    const liveLocalization = liveExperience.localizations.get(locale) ?? null;
    const live = pickAttribute(liveLocalization, 'subtitle');

    if (planned != live) {
      changes.push({ field: `localizations.${locale}.subtitle`, live, planned });
      changedSubtitles.push({ locale, subtitle: planned, liveLocalization });
    }
  }

  return { changes, changedAction, changedSubtitles };
}
