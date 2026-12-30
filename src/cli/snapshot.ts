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
import { type CommandReport, runReportedCommand } from '#src/cli/command-report';
import type { CliUi } from '#src/cli/ui';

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

export function runSnapshotCommand(snapshotCommand: SnapshotCommandRequest): Promise<void> {
  return runReportedCommand('snapshot', snapshotCommand, runSnapshotTask);
}

async function runSnapshotTask(snapshotCommand: SnapshotCommandRequest): Promise<CommandReport> {
  const settings =
    snapshotCommand.settings ?? (await loadLaunchSettings(snapshotCommand.settingsPath));
  const snapshotTask = snapshotCommand.snapshotTask;

  if (snapshotTask.action == 'list') {
    const snapshots = await listStoreSnapshots(settings.projectPath);

    snapshotCommand.ui.intro('launch snapshot list');

    if (snapshots.length == 0) {
      return {
        agentFields: { snapshots },
        noteTitle: null,
        noteLines: [],
        closingLine: 'No snapshots yet. launch sync saves one before it changes a store.',
      };
    }

    return {
      agentFields: { snapshots },
      noteTitle: `${snapshots.length} snapshots, oldest first`,
      noteLines: snapshots.map(describeSnapshot),
      closingLine: 'Compare one with launch snapshot diff <id>.',
    };
  }

  const snapshotStores: SnapshotStores = {
    storeAccess: snapshotCommand.dependencies?.storeAccess ?? createStoreAccess(),
    surfaces: snapshotCommand.dependencies?.surfaces ?? storeSurfaces,
  };
  const restorePlan = await planSnapshotRestore(settings, snapshotTask.snapshotId, snapshotStores);
  const command = `snapshot ${snapshotTask.action}`;

  const { snapshot, manualSteps } = restorePlan;
  const reportedPlans = listReportedPlans(restorePlan.surfacePlans);

  printSurfacePlans(snapshotCommand.ui, command, restorePlan.surfacePlans);

  for (const manualStep of manualSteps) {
    snapshotCommand.ui.warn(manualStep);
  }

  if (snapshotTask.action == 'diff') {
    return {
      agentFields: { snapshot, surfacePlans: reportedPlans, manualSteps },
      noteTitle: null,
      noteLines: [],
      closingLine: 'Read only. Restore it with launch snapshot restore <id>.',
    };
  }

  const approvedPlans = await approveLaunchPlan(restorePlan.surfacePlans, {
    yes: snapshotCommand.yes,
    confirmation: snapshotCommand.ui,
  });

  if (approvedPlans.length == 0) {
    warnAboutManualSteps(snapshotCommand.ui, restorePlan.surfacePlans);

    return {
      agentFields: {
        snapshot,
        surfacePlans: reportedPlans,
        applied: [],
        manualSteps,
        undoSnapshot: null,
      },
      noteTitle: null,
      noteLines: [],
      closingLine: 'No store changes to send.',
    };
  }

  // A restore is a sync too, so it saves the state it replaces.
  const undoSnapshot = await saveStoreSnapshot({ settings, approvedPlans, snapshotStores });
  const { appliedPlans, failure } = await applyPlansUntilFailure(approvedPlans);

  if (failure != null) {
    return {
      agentFields: {
        snapshot,
        surfacePlans: reportedPlans,
        applied: listReportedPlans(appliedPlans),
        manualSteps,
        undoSnapshot,
        failed: createFailedArea(failure),
      },
      noteTitle: null,
      noteLines: [],
      closingLine: null,
      stoppedBy: createStoppedUpdateError({ failure, appliedPlans, snapshot: undoSnapshot }),
    };
  }

  warnAboutManualSteps(snapshotCommand.ui, restorePlan.surfacePlans);

  const restoredAreas = joinAreaNames(approvedPlans);
  const undoLines = listUndoLines(undoSnapshot);

  return {
    agentFields: {
      snapshot,
      surfacePlans: reportedPlans,
      applied: listReportedPlans(approvedPlans),
      manualSteps,
      undoSnapshot,
    },
    noteTitle: null,
    noteLines: [],
    closingLine: [`Restored ${restoredAreas} from ${snapshot.id}.`, ...undoLines].join('\n'),
  };
}

function describeSnapshot(snapshot: StoreSnapshotSummary): string {
  const areaNames = joinAreaNames([...snapshot.capturedSurfaces, ...snapshot.uncapturedSurfaces]);

  return `${snapshot.id}  ${areaNames}`;
}
