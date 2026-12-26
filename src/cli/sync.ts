// launch plan shows what launch sync would change in the stores; launch sync applies it.

import { parseArgs } from 'node:util';

import { loadLaunchSettings, type LaunchSettings } from '#src/settings/launch-settings';
import { saveStoreSnapshot } from '#src/store-sync/store-snapshots';
import { createStoreAccess, type SurfacePlan } from '#src/store-sync/store-surface';
import {
  applyLaunchPlan,
  approveLaunchPlan,
  planLaunch,
  storeSurfaces,
  type LaunchPlanDependencies,
} from '#src/store-sync/store-sync';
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

export async function runSyncCommand(request: SyncCommandRequest): Promise<void> {
  const settings = request.settings ?? (await loadLaunchSettings(request.settingsPath));
  const out = request.out ?? console.log;
  const isAgentReportRequested = request.isAgentReportRequested == true;
  const snapshotStores = {
    storeAccess: request.dependencies?.storeAccess ?? createStoreAccess(),
    surfaces: request.dependencies?.surfaces ?? storeSurfaces,
  };
  const surfacePlans = await planLaunch(settings, snapshotStores);
  const isPlanOnly = request.command == 'plan';

  if (!isAgentReportRequested) {
    printSurfacePlans(request.ui, request.command, surfacePlans);
  }

  const isPlanReportRequested = isPlanOnly && isAgentReportRequested;

  if (isPlanReportRequested) {
    printAgentReport(out, 'plan', { surfacePlans: listReportedPlans(surfacePlans) });

    return;
  }

  if (isPlanOnly) {
    request.ui.outro('Dry run: no store changes were made.');

    return;
  }

  const approvedPlans = await approveLaunchPlan(surfacePlans, {
    yes: request.yes,
    confirmation: request.ui,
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
    request.ui.outro('No store changes needed.');

    return;
  }

  // The snapshot is saved after approval, so a cancelled sync leaves none behind.
  const snapshot = await saveStoreSnapshot(settings, approvedPlans, snapshotStores);

  await applyLaunchPlan(approvedPlans);

  if (isAgentReportRequested) {
    printAgentReport(out, 'sync', {
      surfacePlans: listReportedPlans(surfacePlans),
      applied: listReportedPlans(approvedPlans),
      snapshot,
    });

    return;
  }

  request.ui.outro(
    `Store updated. Undo with launch snapshot restore ${snapshot.id} (saved in .launch/snapshots).`,
  );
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
    const hasNoChanges = surfacePlan.changes.length == 0;

    if (hasNoChanges) {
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
