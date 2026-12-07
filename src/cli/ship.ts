import { loadLaunchSettings } from '#src/settings/launch-settings';
import { planShip, ship } from '#src/release/ship';
import type { LaunchSettings, Platform } from '#src/settings/launch-settings';
import type { CliUi } from '#src/cli/ui';

export interface ShipCommandRequest {
  ui: CliUi;
  settingsPath?: string | undefined;
  platform?: Platform | undefined;
  yes: boolean;
  dryRun?: boolean;
}

export async function runShipCommand(request: ShipCommandRequest): Promise<void> {
  const settings = await loadLaunchSettings(request.settingsPath);
  const platforms = pickPlatforms(settings, request.platform);
  const isDryRun = request.dryRun == true;

  if (isDryRun) {
    request.ui.intro('launch ship --dry-run');

    const plan = await planShip(settings, platforms);

    plan.steps.forEach(function printStep(step) {
      request.ui.step(`${step.platform}: ${step.step} — ${step.detail}`);
    });
    plan.manualBlockers.forEach(function printBlocker(blocker) {
      request.ui.warn(`${blocker.code}: ${blocker.label} — ${blocker.detail}`);
    });
    request.ui.outro(`Dry run only. No builds, uploads, or store changes were made.`);

    return;
  }

  request.ui.intro('launch ship');

  const shipReports = await ship({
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

  shipReports.forEach(function printShipReport(shipReport) {
    request.ui.step(`${shipReport.platform}: ${shipReport.artifact}`);
    shipReport.details.forEach(function printDetail(detail) {
      request.ui.step(`  - ${detail}`);
    });
  });

  const hasShippedIos = shipReports.some(function isIosShip(shipReport) {
    return shipReport.platform == 'ios';
  });

  if (hasShippedIos) {
    request.ui.outro('Shipped. Open App Store Connect to see review status.');

    return;
  }

  request.ui.outro('Shipped. Open Google Play Console to see release status.');
}

function pickPlatforms(settings: LaunchSettings, requested: Platform | undefined): Platform[] {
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
