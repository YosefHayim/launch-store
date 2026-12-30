// launch plan shows what launch sync would change in the stores; launch sync applies it.

import { parseArgs } from 'node:util';

import { loadLaunchSettings, type LaunchSettings } from '#src/settings/launch-settings';
import { saveStoreSnapshot } from '#src/store-sync/store-snapshots';
import { createStoreAccess, type SurfacePlan } from '#src/store-sync/store-surface';
import {
  applyPlansUntilFailure,
  approveLaunchPlan,
  planLaunch,
  storeSurfaces,
  type LaunchPlanDependencies,
} from '#src/store-sync/store-sync';
import {
  createFailedArea,
  createStoppedUpdateError,
  listUndoLines,
  warnAboutManualSteps,
} from '#src/cli/store-update';
import { type CliUi, printAgentReport } from '#src/cli/ui';

export type SyncCommand = 'plan' | 'sync';

export interface SyncCommandRequest {
  ui: CliUi;
  out?: (message: string) => void;
  command: SyncCommand;
  yes: boolean;
  isAgentReportRequested?: boolean;
  settings?: LaunchSettings;
  settingsPath?: string | undefined;
  dependencies?: LaunchPlanDependencies;
}

export function parsePlanArguments(commandArguments: string[]) {
  const { values: flags } = parseArgs({
    args: commandArguments,
    options: {
      config: { type: 'string' },
      json: { type: 'boolean', default: false },
    },
  });
  const command: SyncCommand = 'plan';

  return {
    command,
    settingsPath: flags.config,
    yes: false,
    isAgentReportRequested: flags.json,
  };
}

export function parseSyncArguments(commandArguments: string[]) {
  const { values: flags } = parseArgs({
    args: commandArguments,
    options: {
      config: { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
      yes: { type: 'boolean', short: 'y', default: false },
      json: { type: 'boolean', default: false },
    },
  });
  let command: SyncCommand = 'sync';

  if (flags['dry-run']) {
    command = 'plan';
  }

  return {
    command,
    settingsPath: flags.config,
    yes: flags.yes,
    isAgentReportRequested: flags.json,
  };
}

export async function runSyncCommand(syncCommand: SyncCommandRequest): Promise<void> {
  const settings = syncCommand.settings ?? (await loadLaunchSettings(syncCommand.settingsPath));
  const out = syncCommand.out ?? console.log;
  const isAgentReportRequested = syncCommand.isAgentReportRequested == true;
  const snapshotStores = {
    storeAccess: syncCommand.dependencies?.storeAccess ?? createStoreAccess(),
    surfaces: syncCommand.dependencies?.surfaces ?? storeSurfaces,
  };
  const surfacePlans = await planLaunch(settings, snapshotStores);
  const isPlanOnly = syncCommand.command == 'plan';

  if (!isAgentReportRequested) {
    printSurfacePlans(syncCommand.ui, syncCommand.command, surfacePlans);
  }

  const isPlanReportRequested = isPlanOnly && isAgentReportRequested;

  if (isPlanReportRequested) {
    printAgentReport(out, 'plan', { surfacePlans: listReportedPlans(surfacePlans) });

    return;
  }

  if (isPlanOnly) {
    syncCommand.ui.outro('Dry run: no store changes were made.');

    return;
  }

  const approvedPlans = await approveLaunchPlan(surfacePlans, {
    yes: syncCommand.yes,
    confirmation: syncCommand.ui,
  });
  const hasNoApprovedPlans = approvedPlans.length == 0;
  const isEmptySyncReportRequested = hasNoApprovedPlans && isAgentReportRequested;

  if (isEmptySyncReportRequested) {
    printAgentReport(out, 'sync', {
      surfacePlans: listReportedPlans(surfacePlans),
      applied: [],
      snapshot: null,
    });

    return;
  }

  if (hasNoApprovedPlans) {
    warnAboutManualSteps(syncCommand.ui, surfacePlans);
    syncCommand.ui.outro('No store changes to send.');

    return;
  }

  // The snapshot is saved after approval, so a cancelled sync leaves none behind.
  const snapshot = await saveStoreSnapshot({ settings, approvedPlans, snapshotStores });
  const { appliedPlans, failure } = await applyPlansUntilFailure(approvedPlans);

  if (failure != null) {
    if (isAgentReportRequested) {
      printAgentReport(out, 'sync', {
        surfacePlans: listReportedPlans(surfacePlans),
        applied: listReportedPlans(appliedPlans),
        snapshot,
        failed: createFailedArea(failure),
      });
    }

    throw createStoppedUpdateError({ failure, appliedPlans, snapshot });
  }

  if (isAgentReportRequested) {
    printAgentReport(out, 'sync', {
      surfacePlans: listReportedPlans(surfacePlans),
      applied: listReportedPlans(approvedPlans),
      snapshot,
    });

    return;
  }

  warnAboutManualSteps(syncCommand.ui, surfacePlans);

  const undoLines = listUndoLines(snapshot);

  syncCommand.ui.outro(['Store updated.', ...undoLines].join('\n'));
}

/** Drops applyChanges, which is not part of the report. */
export function listReportedPlans(
  surfacePlans: readonly SurfacePlan[],
): Omit<SurfacePlan, 'applyChanges'>[] {
  return surfacePlans.map(function pickReportedPlan(surfacePlan) {
    return {
      surface: surfacePlan.surface,
      store: surfacePlan.store,
      changes: surfacePlan.changes,
      manualBlockers: surfacePlan.manualBlockers,
    };
  });
}

/** Prints each surface's changes and blockers under a launch <command> heading. */
export function printSurfacePlans(
  ui: CliUi,
  command: string,
  surfacePlans: readonly SurfacePlan[],
): void {
  ui.intro(`launch ${command}`);

  for (const surfacePlan of surfacePlans) {
    if (surfacePlan.changes.length == 0) {
      ui.step(`${surfacePlan.store} ${surfacePlan.surface}: up to date`);
    }

    for (const change of surfacePlan.changes) {
      ui.step(
        `${surfacePlan.store} ${surfacePlan.surface} ${change.field}: ${String(change.live)} → ${String(change.planned)}`,
      );
    }

    for (const blocker of surfacePlan.manualBlockers) {
      ui.warn(`${blocker.code}: ${blocker.label} — ${blocker.detail} (${blocker.source})`);
    }
  }
}
