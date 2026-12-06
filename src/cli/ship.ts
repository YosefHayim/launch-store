import { loadConfig } from '../launch-settings.ts';
import { planShip, ship } from '../ship.ts';
import type { Platform } from '../launch-settings.ts';
import type { CliUi } from './ui.ts';

export interface ShipCommandOptions {
  ui: CliUi;
  configPath?: string;
  platform?: Platform;
  yes: boolean;
  dryRun?: boolean;
}

export async function runShipCommand(options: ShipCommandOptions): Promise<void> {
  const config = await loadConfig(options.configPath);
  const platforms = resolvePlatforms(config, options.platform);
  options.ui.intro(options.dryRun == true ? 'launch ship --dry-run' : 'launch ship');

  if (options.dryRun == true) {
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

  results.forEach(function print(result) {
    options.ui.info(`${result.platform}: ${result.artifact}`);
    result.details.forEach(function printDetail(detail) {
      options.ui.info(`  - ${detail}`);
    });
  });
  options.ui.outro(
    results.some(function isIos(result) {
      return result.platform == 'ios';
    })
      ? 'Shipped. Open App Store Connect to see review status.'
      : 'Shipped. Open Google Play Console to see release status.',
  );
}

function resolvePlatforms(
  config: Awaited<ReturnType<typeof loadConfig>>,
  requested: Platform | undefined,
): Platform[] {
  if (requested != null) {
    return [requested];
  }

  const platforms: Platform[] = [];

  if (config.ios != null) {
    platforms.push('ios');
  }

  if (config.android != null) {
    platforms.push('android');
  }

  return platforms;
}
