// launch adopt pulls the live store settings into launch.config.ts after one
// confirmation, so the next launch plan starts from what the stores hold.

import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { rewriteSettingsFile } from '#src/settings/settings-file';
import { loadLaunchSettings, type LaunchSettings } from '#src/settings/launch-settings';
import { planStoreAdoption } from '#src/store-sync/store-adoption';
import { createStoreAccess } from '#src/store-sync/store-surface';
import { storeSurfaces, type LaunchPlanDependencies } from '#src/store-sync/store-sync';
import { type CommandReport, runReportedCommand } from '#src/cli/command-report';
import type { CliUi } from '#src/cli/ui';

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

export function runAdoptCommand(adoptCommand: AdoptCommandRequest): Promise<void> {
  return runReportedCommand('adopt', adoptCommand, adoptLiveSettings);
}

async function adoptLiveSettings(adoptCommand: AdoptCommandRequest): Promise<CommandReport> {
  const settingsPath = resolve(process.cwd(), adoptCommand.settingsPath ?? 'launch.config.ts');
  const settings = adoptCommand.settings ?? (await loadLaunchSettings(settingsPath));

  adoptCommand.ui.intro('launch adopt');

  const storeAdoption = await planStoreAdoption(settings, {
    storeAccess: adoptCommand.dependencies?.storeAccess ?? createStoreAccess(),
    surfaces: adoptCommand.dependencies?.surfaces ?? storeSurfaces,
  });
  const changedFields = storeAdoption.changedFields;

  if (changedFields.length == 0) {
    return {
      agentFields: { changedFields, settingsPath },
      noteTitle: null,
      noteLines: [],
      closingLine: 'launch.config.ts already matches the stores.',
    };
  }

  adoptCommand.ui.note(
    changedFields.join('\n'),
    'Live store fields that differ from launch.config.ts',
  );

  await rewriteSettingsFile({
    settingsPath,
    settings: storeAdoption.adoptedSettings,
    question: `Rewrite launch.config.ts with ${String(changedFields.length)} live store fields?`,
    ui: adoptCommand.ui,
    yes: adoptCommand.yes,
    shouldWarn: true,
  });

  return {
    agentFields: { changedFields, settingsPath },
    noteTitle: null,
    noteLines: [],
    closingLine: `Wrote ${settingsPath}. Check it with launch plan.`,
  };
}
