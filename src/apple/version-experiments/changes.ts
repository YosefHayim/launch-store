import { pickAttribute } from '#src/apple/documents';
import type { StoreChange } from '#src/store-sync/store-surface';
import type { AppleExperiment } from '#src/apple/version-experiments/settings';
import type { LiveExperiment } from '#src/apple/version-experiments/live-state';

/** The traffic share and treatment changes, which change only before review. */
export function listTestChanges(
  experimentName: string,
  plannedExperiment: AppleExperiment,
  liveExperiment: LiveExperiment | null,
): StoreChange[] {
  const changes: StoreChange[] = [];
  const planned = String(plannedExperiment.trafficProportion);
  const liveTrafficProportion = liveExperiment?.experiment.attributes?.['trafficProportion'];
  let live: string | null = null;

  if (typeof liveTrafficProportion == 'number') {
    live = String(liveTrafficProportion);
  }

  if (planned != live) {
    changes.push({ field: `${experimentName}.trafficProportion`, live, planned });
  }

  for (const [treatmentName, plannedTreatment] of Object.entries(plannedExperiment.treatments)) {
    const treatmentField = `${experimentName}.treatments.${treatmentName}`;
    const liveTreatment = liveExperiment?.treatments.get(treatmentName) ?? null;

    if (liveTreatment == null) {
      changes.push({ field: treatmentField, live: null, planned: treatmentName });
    }

    const plannedAppIconName = plannedTreatment.appIconName ?? null;
    const liveAppIconName = pickAttribute(liveTreatment, 'appIconName');
    // A field left out of the settings file keeps its store value.
    const isAppIconChanged = plannedAppIconName != null && plannedAppIconName != liveAppIconName;

    if (isAppIconChanged) {
      changes.push({
        field: `${treatmentField}.appIconName`,
        live: liveAppIconName,
        planned: plannedAppIconName,
      });
    }
  }

  return changes;
}
