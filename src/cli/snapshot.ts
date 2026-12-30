// launch snapshot lists the store states launch sync saved, shows what restoring one
// would change, and restores it after one confirmation.

import { parseArgs } from 'node:util';

import { loadLaunchSettings, type LaunchSettings } from '#src/settings/launch-settings';
import {
  listStoreSnapshots,
  planSnapshotRestore,
  saveStoreSnapshot,
  type SnapshotStores,
  type StoreSnapshotSummary,
} from '#src/store-sync/store-snapshots';
import { createStoreAccess } from '#src/store-sync/store-surface';
import {
  applyPlansUntilFailure,
  approveLaunchPlan,
  storeSurfaces,
  type LaunchPlanDependencies,
} from '#src/store-sync/store-sync';
import { rejectExtraWords, usageError } from '#src/cli/command-arguments';
import {
  createFailedArea,
  createStoppedUpdateError,
  joinAreaNames,
  listUndoLines,
  warnAboutManualSteps,
} from '#src/cli/store-update';
import { listReportedPlans, printSurfacePlans } from '#src/cli/sync';
import { type CliUi, printAgentReport } from '#src/cli/ui';

/** What launch snapshot does: list the snapshots, or diff or restore one. */
export type SnapshotTask = SnapshotListing | SnapshotChoice;

interface SnapshotListing {
  action: 'list';
}

interface SnapshotChoice {
  action: 'diff' | 'restore';
  snapshotId: string;
}

export interface SnapshotCommandRequest {
  ui: CliUi;
  out?: (message: string) => void;
  snapshotTask: SnapshotTask;
  yes: boolean;
  isAgentReportRequested?: boolean;
  settings?: LaunchSettings;
  settingsPath?: string | undefined;
  dependencies?: LaunchPlanDependencies;
}

export function parseSnapshotArguments(commandArguments: string[]) {
  const { values: flags, positionals: words } = parseArgs({
    args: commandArguments,
    allowPositionals: true,
    options: {
      config: { type: 'string' },
      yes: { type: 'boolean', short: 'y', default: false },
      json: { type: 'boolean', default: false },
    },
  });

  return {
    snapshotTask: parseSnapshotTask(words),
    settingsPath: flags.config,
    yes: flags.yes,
    isAgentReportRequested: flags.json,
  };
}

function parseSnapshotTask(words: readonly string[]): SnapshotTask {
  const [action, snapshotId] = words;

  switch (action) {
    case 'list':
      rejectExtraWords(words, 1);

      return { action };
    case 'diff':
    case 'restore':
      rejectExtraWords(words, 2);

      if (snapshotId == null) {
        throw usageError(`snapshot ${action} needs a snapshot ID from launch snapshot list.`);
      }

      return { action, snapshotId };
    default:
      throw usageError('snapshot needs list, diff, or restore.');
  }
}

export async function runSnapshotCommand(snapshotCommand: SnapshotCommandRequest): Promise<void> {
  const settings =
    snapshotCommand.settings ?? (await loadLaunchSettings(snapshotCommand.settingsPath));
  const out = snapshotCommand.out ?? console.log;
  const isAgentReportRequested = snapshotCommand.isAgentReportRequested == true;
  const snapshotTask = snapshotCommand.snapshotTask;

  if (snapshotTask.action == 'list') {
    const snapshots = await listStoreSnapshots(settings.projectPath);

    if (isAgentReportRequested) {
      printAgentReport(out, 'snapshot', { snapshots });

      return;
    }

    snapshotCommand.ui.intro('launch snapshot list');

    const snapshotSummaries = snapshots.map(describeSnapshot);

    if (snapshotSummaries.length == 0) {
      snapshotCommand.ui.outro(
        'No snapshots yet. launch sync saves one before it changes a store.',
      );

      return;
    }

    snapshotCommand.ui.note(
      snapshotSummaries.join('\n'),
      `${snapshots.length} snapshots, oldest first`,
    );
    snapshotCommand.ui.outro('Compare one with launch snapshot diff <id>.');

    return;
  }

  const snapshotStores: SnapshotStores = {
    storeAccess: snapshotCommand.dependencies?.storeAccess ?? createStoreAccess(),
    surfaces: snapshotCommand.dependencies?.surfaces ?? storeSurfaces,
  };
  const restorePlan = await planSnapshotRestore(settings, snapshotTask.snapshotId, snapshotStores);
  const command = `snapshot ${snapshotTask.action}`;

  if (!isAgentReportRequested) {
    printSurfacePlans(snapshotCommand.ui, command, restorePlan.surfacePlans);

    for (const manualStep of restorePlan.manualSteps) {
      snapshotCommand.ui.warn(manualStep);
    }
  }

  const isDiffOnly = snapshotTask.action == 'diff';
  const isDiffReportRequested = isDiffOnly && isAgentReportRequested;

  if (isDiffReportRequested) {
    printAgentReport(out, 'snapshot', {
      snapshot: restorePlan.snapshot,
      surfacePlans: listReportedPlans(restorePlan.surfacePlans),
      manualSteps: restorePlan.manualSteps,
    });

    return;
  }

  if (isDiffOnly) {
    snapshotCommand.ui.outro('Read only. Restore it with launch snapshot restore <id>.');

    return;
  }

  const approvedPlans = await approveLaunchPlan(restorePlan.surfacePlans, {
    yes: snapshotCommand.yes,
    confirmation: snapshotCommand.ui,
  });
  const hasNoApprovedPlans = approvedPlans.length == 0;
  const isEmptyRestoreReportRequested = hasNoApprovedPlans && isAgentReportRequested;

  if (isEmptyRestoreReportRequested) {
    printAgentReport(out, 'snapshot', {
      snapshot: restorePlan.snapshot,
      surfacePlans: listReportedPlans(restorePlan.surfacePlans),
      applied: [],
      manualSteps: restorePlan.manualSteps,
      undoSnapshot: null,
    });

    return;
  }

  if (hasNoApprovedPlans) {
    warnAboutManualSteps(snapshotCommand.ui, restorePlan.surfacePlans);
    snapshotCommand.ui.outro('No store changes to send.');

    return;
  }

  // A restore is a sync too, so it saves the state it replaces.
  const undoSnapshot = await saveStoreSnapshot({ settings, approvedPlans, snapshotStores });
  const { appliedPlans, failure } = await applyPlansUntilFailure(approvedPlans);

  if (failure != null) {
    if (isAgentReportRequested) {
      printAgentReport(out, 'snapshot', {
        snapshot: restorePlan.snapshot,
        surfacePlans: listReportedPlans(restorePlan.surfacePlans),
        applied: listReportedPlans(appliedPlans),
        manualSteps: restorePlan.manualSteps,
        undoSnapshot,
        failed: createFailedArea(failure),
      });
    }

    throw createStoppedUpdateError({ failure, appliedPlans, snapshot: undoSnapshot });
  }

  if (isAgentReportRequested) {
    printAgentReport(out, 'snapshot', {
      snapshot: restorePlan.snapshot,
      surfacePlans: listReportedPlans(restorePlan.surfacePlans),
      applied: listReportedPlans(approvedPlans),
      manualSteps: restorePlan.manualSteps,
      undoSnapshot,
    });

    return;
  }

  warnAboutManualSteps(snapshotCommand.ui, restorePlan.surfacePlans);

  const restoredAreas = joinAreaNames(approvedPlans);
  const undoLines = listUndoLines(undoSnapshot);

  snapshotCommand.ui.outro(
    [`Restored ${restoredAreas} from ${restorePlan.snapshot.id}.`, ...undoLines].join('\n'),
  );
}

function describeSnapshot(snapshot: StoreSnapshotSummary): string {
  const areaNames = joinAreaNames([...snapshot.capturedSurfaces, ...snapshot.uncapturedSurfaces]);

  return `${snapshot.id}  ${areaNames}`;
}
