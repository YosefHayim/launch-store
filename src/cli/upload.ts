import { parseArgs } from 'node:util';

import { loadLaunchSettings } from '#src/settings/launch-settings';
import { planUpload, uploadApp } from '#src/release/upload';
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

export async function runUploadCommand(request: UploadCommandRequest): Promise<void> {
  const settings = await loadLaunchSettings(request.settingsPath);
  const platforms = pickPlatforms(settings, request.platform);
  const isDryRun = request.dryRun == true;

  if (isDryRun) {
    request.ui.intro('launch upload --dry-run');

    const plan = await planUpload(settings, platforms);

    plan.steps.forEach(function printStep(step) {
      request.ui.step(`${step.platform}: ${step.step} — ${step.detail}`);
    });
    plan.manualBlockers.forEach(function printBlocker(blocker) {
      request.ui.warn(`${blocker.code}: ${blocker.label} — ${blocker.detail}`);
    });
    request.ui.outro(`Dry run only. No builds, uploads, or store changes were made.`);

    return;
  }

  request.ui.intro('launch upload');

  const uploadReports = await uploadApp({
    settings,
    platforms,
    dependencies: {
      yes: request.yes,
      confirmation: {
        async confirm(message) {
          return request.ui.confirm(message);
        },
      },
    },
  });

  uploadReports.forEach(function printUploadReport(uploadReport) {
    request.ui.step(`${uploadReport.platform}: ${uploadReport.artifact}`);
    uploadReport.details.forEach(function printDetail(detail) {
      request.ui.step(`  - ${detail}`);
    });
  });

  request.ui.outro('Uploaded for testing. Run launch submit when you are ready for review.');
}

export function pickPlatforms(
  settings: LaunchSettings,
  requested: Platform | undefined,
): Platform[] {
  const hasRequestedPlatform = requested != null;

  if (hasRequestedPlatform) {
    return [requested];
  }

  const platforms: Platform[] = [];
  const hasIosApp = settings.ios != null;

  if (hasIosApp) {
    platforms.push('ios');
  }

  const hasAndroidApp = settings.android != null;

  if (hasAndroidApp) {
    platforms.push('android');
  }

  return platforms;
}
