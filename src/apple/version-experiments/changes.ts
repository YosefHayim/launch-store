import { pickAttribute, type AppleResource } from '#src/apple/connection/documents';
import type { StoreChange } from '#src/store-sync/store-surface';
import type { AppleExperiment } from '#src/apple/version-experiments/settings';
import type { LiveExperiment } from '#src/apple/version-experiments/live-state';

/** A treatment to create, when liveTreatment is null, or one whose app icon changes. */
export interface ChangedTreatment {
  treatmentName: string;
  liveTreatment: AppleResource | null;
  /** The app icon to set, or null when it stays as it is. */
  changedAppIconName: string | null;
}

/** What the plan shows, and the same changes in the shape the save sends. */
export interface ExperimentChanges {
  changes: StoreChange[];
  isTrafficChanged: boolean;
  changedTreatments: ChangedTreatment[];
}

/** The traffic share and treatment changes, which change only before review. */
export function findExperimentChanges(
  experimentName: string,
  plannedExperiment: AppleExperiment,
  liveExperiment: LiveExperiment | null,
): ExperimentChanges {
  const changes: StoreChange[] = [];
  const changedTreatments: ChangedTreatment[] = [];
  const planned = String(plannedExperiment.trafficProportion);
  const liveTrafficProportion = liveExperiment?.experiment.attributes?.['trafficProportion'];
  let live: string | null = null;

  if (typeof liveTrafficProportion == 'number') {
    live = String(liveTrafficProportion);
  }

  const isTrafficChanged = planned != live;

  if (isTrafficChanged) {
    changes.push({ field: `${experimentName}.trafficProportion`, live, planned });
  }

  for (const [treatmentName, plannedTreatment] of Object.entries(plannedExperiment.treatments)) {
    const treatmentField = `${experimentName}.treatments.${treatmentName}`;
    const liveTreatment = liveExperiment?.treatments.get(treatmentName) ?? null;
    const plannedAppIconName = plannedTreatment.appIconName;
    const liveAppIconName = pickAttribute(liveTreatment, 'appIconName');
    let changedAppIconName: string | null = null;

    if (liveTreatment == null) {
      changes.push({ field: treatmentField, live: null, planned: treatmentName });
    }

    // A field left out of the settings file keeps its store value.
    if (plannedAppIconName != null && plannedAppIconName != liveAppIconName) {
      changes.push({
        field: `${treatmentField}.appIconName`,
        live: liveAppIconName,
        planned: plannedAppIconName,
      });
      changedAppIconName = plannedAppIconName;
    }

    if (liveTreatment == null || changedAppIconName != null) {
      changedTreatments.push({ treatmentName, liveTreatment, changedAppIconName });
    }
  }

  return { changes, isTrafficChanged, changedTreatments };
}
