// What launch sync and launch snapshot restore say after they write to the stores: what can be
// undone, what launch left out, and how far a run got when it stopped halfway.

import type { CliUi } from '#src/cli/ui';
import type { StoreSnapshotSummary, SurfaceIdentity } from '#src/store-sync/store-snapshots';
import { listLockedPlans, type LaunchPlanFailure } from '#src/store-sync/store-sync';
import type { SurfacePlan } from '#src/store-sync/store-surface';
import { pickErrorMessage } from '#src/unknown-fields';

/** Area names as the plan prints them, such as "apple storeListing, google testers". */
export function joinAreaNames(areas: readonly SurfaceIdentity[]): string {
  const areaNames = areas.map(function describeArea(area) {
    return `${area.store} ${area.surface}`;
  });

  return areaNames.join(', ');
}

/** Promises undo only for the areas the snapshot saved, and names the other ones. */
export function listUndoLines(snapshot: StoreSnapshotSummary): string[] {
  const undoLines: string[] = [];

  if (snapshot.capturedSurfaces.length > 0) {
    const savedAreas = joinAreaNames(snapshot.capturedSurfaces);

    undoLines.push(`Undo ${savedAreas} with launch snapshot restore ${snapshot.id}.`);
  }

  if (snapshot.uncapturedSurfaces.length > 0) {
    const unsavedAreas = joinAreaNames(snapshot.uncapturedSurfaces);

    undoLines.push(`Can't be undone by launch: ${unsavedAreas}.`);
  }

  return undoLines;
}

/** Names the locked areas that were not sent, and reminds of the manual steps in the plan above. */
export function warnAboutManualSteps(ui: CliUi, surfacePlans: readonly SurfacePlan[]): void {
  const lockedPlans = listLockedPlans(surfacePlans);

  if (lockedPlans.length > 0) {
    ui.warn(`Not sent, because it is locked: ${joinAreaNames(lockedPlans)}.`);
  }

  const manualBlockers = surfacePlans.flatMap(function pickManualBlockers(surfacePlan) {
    return surfacePlan.manualBlockers;
  });

  if (manualBlockers.length > 0) {
    ui.warn(`Not done by launch: ${String(manualBlockers.length)} manual step(s), listed above.`);
  }
}

/** The part of a --json report that says where the run stopped. */
export function createFailedArea(failure: LaunchPlanFailure) {
  return {
    store: failure.failedPlan.store,
    surface: failure.failedPlan.surface,
    message: pickErrorMessage(failure.error),
  };
}

interface StoppedUpdate {
  failure: LaunchPlanFailure;
  appliedPlans: readonly SurfacePlan[];
  snapshot: StoreSnapshotSummary;
}

/** The error of a run that stopped halfway: what was sent before it, and how to undo it. */
export function createStoppedUpdateError({
  failure,
  appliedPlans,
  snapshot,
}: StoppedUpdate): Error {
  const failedArea = joinAreaNames([failure.failedPlan]);
  const stoppedLines = [`Stopped at ${failedArea}: ${pickErrorMessage(failure.error)}`];

  if (appliedPlans.length > 0) {
    stoppedLines.push(`Updated before that: ${joinAreaNames(appliedPlans)}.`);
  }

  stoppedLines.push(
    `${failedArea} may be partly updated.`,
    `The state before this run is snapshot ${snapshot.id}.`,
    ...listUndoLines(snapshot),
  );

  return new Error(stoppedLines.join('\n'), { cause: failure.error });
}
