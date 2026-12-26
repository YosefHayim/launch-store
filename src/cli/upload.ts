import { parseArgs } from 'node:util';

import { loadLaunchSettings } from '#src/settings/launch-settings';
import { planUpload } from '#src/release/upload-plan';
import { uploadApp } from '#src/release/upload';
import type { LaunchSettings, Platform } from '#src/settings/launch-settings';
import { parsePlatformFlag } from '#src/cli/command-arguments';
import type { CliUi } from '#src/cli/ui';

export interface UploadCommandRequest {
  ui: CliUi;
  settingsPath?: string | undefined;
  platform?: Platform | undefined;
  yes: boolean;
  dryRun?: boolean;
}

export function parseUploadArguments(commandArguments: string[]) {
  const { values: flags } = parseArgs({
    args: commandArguments,
    options: {
      config: { type: 'string' },
      platform: { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
      yes: { type: 'boolean', short: 'y', default: false },
    },
  });

  return {
    settingsPath: flags.config,
    platform: parsePlatformFlag(flags.platform),
    dryRun: flags['dry-run'],
    yes: flags.yes,
  };
}

export async function runUploadCommand(uploadCommand: UploadCommandRequest): Promise<void> {
  const settings = await loadLaunchSettings(uploadCommand.settingsPath);
  const platforms = pickPlatforms(settings, uploadCommand.platform);

  if (uploadCommand.dryRun == true) {
    uploadCommand.ui.intro('launch upload --dry-run');

    const plan = await planUpload(settings, platforms);

    plan.steps.forEach(function printStep(step) {
      uploadCommand.ui.step(`${step.platform}: ${step.step} — ${step.detail}`);
    });
    plan.manualBlockers.forEach(function printBlocker(blocker) {
      uploadCommand.ui.warn(`${blocker.code}: ${blocker.label} — ${blocker.detail}`);
    });
    uploadCommand.ui.outro(`Dry run only. No builds, uploads, or store changes were made.`);

    return;
  }

  uploadCommand.ui.intro('launch upload');

  const uploadReports = await uploadApp({
    settings,
    platforms,
    dependencies: {
      yes: uploadCommand.yes,
      confirmation: {
        async confirm(message) {
          return uploadCommand.ui.confirm(message);
        },
      },
    },
  });

  uploadReports.forEach(function printUploadReport(uploadReport) {
    uploadCommand.ui.step(`${uploadReport.platform}: ${uploadReport.artifact}`);
    uploadReport.details.forEach(function printDetail(detail) {
      uploadCommand.ui.step(`  - ${detail}`);
    });
  });

  uploadCommand.ui.outro('Uploaded for testing. Run launch submit when you are ready for review.');
}

export function pickPlatforms(
  settings: LaunchSettings,
  requested: Platform | undefined,
): Platform[] {
  if (requested != null) {
    return [requested];
  }

  const platforms: Platform[] = [];

  if (settings.ios != null) {
    platforms.push('ios');
  }

  if (settings.android != null) {
    platforms.push('android');
  }

  return platforms;
}
