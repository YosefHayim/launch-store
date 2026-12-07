import { loadConfig } from '../launch-settings.ts';
import { planShip, ship } from '../ship.ts';
import type { LaunchConfig, Platform } from '../launch-settings.ts';
import type { CliUi } from './ui.ts';

export interface ShipCommandOptions {
  ui: CliUi;
  configPath?: string | undefined;
  platform?: Platform | undefined;
  yes: boolean;
  dryRun?: boolean;
}

export async function runShipCommand(options: ShipCommandOptions): Promise<void> {
  const config = await loadConfig(options.configPath);
  const platforms = resolvePlatforms(config, options.platform);
  const isDryRun = options.dryRun == true;

  if (isDryRun) {
    options.ui.intro('launch ship --dry-run');

    const plan = await planShip(config, platforms);

    plan.steps.forEach(function printStep(step) {
      options.ui.info(`${step.platform}: ${step.step} — ${step.detail}`);
    });
    plan.manualBlockers.forEach(function printBlocker(blocker) {
      options.ui.warn(`${blocker.code}: ${blocker.label} — ${blocker.detail}`);
    });
    options.ui.outro(`Dry run only. No builds, uploads, or store changes were made.`);

    return;
  }

  options.ui.intro('launch ship');

  const results = await ship({
    config,
    platforms,
    dependencies: {
      yes: options.yes,
      confirmation: {
        async confirm(message) {
          return options.ui.confirm(message);
        },
      },
    },
  });

  results.forEach(function printShipReport(result) {
    options.ui.info(`${result.platform}: ${result.artifact}`);
    result.details.forEach(function printDetail(detail) {
      options.ui.info(`  - ${detail}`);
    });
  });

  const hasShippedIos = results.some(function isIosShip(result) {
    return result.platform == 'ios';
  });

  if (hasShippedIos) {
    options.ui.outro('Shipped. Open App Store Connect to see review status.');

    return;
  }

  options.ui.outro('Shipped. Open Google Play Console to see release status.');
}

function resolvePlatforms(config: LaunchConfig, requested: Platform | undefined): Platform[] {
  const hasRequestedPlatform = requested != null;

  if (hasRequestedPlatform) {
    return [requested];
  }

  const platforms: Platform[] = [];
  const hasIosApp = config.ios != null;

  if (hasIosApp) {
    platforms.push('ios');
  }

  const hasAndroidApp = config.android != null;

  if (hasAndroidApp) {
    platforms.push('android');
  }

  return platforms;
}
