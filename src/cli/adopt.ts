// launch adopt pulls the live store settings into launch.config.ts after one
// confirmation, so the next launch plan starts from what the stores hold.

import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { confirmChange } from '#src/confirm-change';
import {
  createLaunchSettingsFileCode,
  loadLaunchSettings,
  type LaunchSettings,
} from '#src/settings/launch-settings';
import { planStoreAdoption } from '#src/store-sync/store-adoption';
import { createStoreAccess } from '#src/store-sync/store-surface';
import { storeSurfaces, type LaunchPlanDependencies } from '#src/store-sync/store-sync';
import { type CliUi, printAgentReport } from '#src/cli/ui';

export interface AdoptCommandRequest {
  ui: CliUi;
  out?: (message: string) => void;
  yes: boolean;
  isAgentReportRequested?: boolean;
  settings?: LaunchSettings;
  settingsPath?: string | undefined;
  dependencies?: LaunchPlanDependencies;
}

export function parseAdoptArguments(commandArguments: string[]) {
  const { values: flags } = parseArgs({
    args: commandArguments,
    options: {
      config: { type: 'string' },
      yes: { type: 'boolean', short: 'y', default: false },
      json: { type: 'boolean', default: false },
    },
  });

  return {
    settingsPath: flags.config,
    yes: flags.yes,
    isAgentReportRequested: flags.json,
  };
}

export async function runAdoptCommand(request: AdoptCommandRequest): Promise<void> {
  const settingsPath = resolve(process.cwd(), request.settingsPath ?? 'launch.config.ts');
  const settings = request.settings ?? (await loadLaunchSettings(settingsPath));
  const out = request.out ?? console.log;
  const isAgentReportRequested = request.isAgentReportRequested == true;

  if (!isAgentReportRequested) {
    request.ui.intro('launch adopt');
  }

  const storeAdoption = await planStoreAdoption(settings, {
    storeAccess: request.dependencies?.storeAccess ?? createStoreAccess(),
    surfaces: request.dependencies?.surfaces ?? storeSurfaces,
  });
  const changedFields = storeAdoption.changedFields;
  const hasNoChangedFields = changedFields.length == 0;
  const isEmptyReportRequested = hasNoChangedFields && isAgentReportRequested;

  if (isEmptyReportRequested) {
    printAgentReport(out, 'adopt', { changedFields, settingsPath });

    return;
  }

  if (hasNoChangedFields) {
    request.ui.outro('launch.config.ts already matches the stores.');

    return;
  }

  if (!isAgentReportRequested) {
    request.ui.note(
      changedFields.join('\n'),
      'Live store fields that differ from launch.config.ts',
    );
    request.ui.warn('Rewriting launch.config.ts drops its comments and formatting.');
  }

  await confirmChange(
    { yes: request.yes, confirmation: request.ui },
    `Rewrite launch.config.ts with ${String(changedFields.length)} live store fields?`,
  );
  await writeFile(
    settingsPath,
    createLaunchSettingsFileCode(storeAdoption.adoptedSettings),
    'utf8',
  );

  if (isAgentReportRequested) {
    printAgentReport(out, 'adopt', { changedFields, settingsPath });

    return;
  }

  request.ui.outro(`Wrote ${settingsPath}. Check it with launch plan.`);
}
