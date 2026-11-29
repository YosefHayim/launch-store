import { loadConfig } from '../config.ts';
import { ship } from '../ship.ts';
import type { Platform } from '../types.ts';
import type { CliUi } from './ui.ts';

export interface ShipCommandOptions {
  ui: CliUi;
  configPath?: string;
  platform?: Platform;
  yes: boolean;
}

export async function runShipCommand(options: ShipCommandOptions): Promise<void> {
  const config = await loadConfig(options.configPath);
  const platforms = resolvePlatforms(config, options.platform);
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

  results.forEach(function print(result) {
    options.ui.info(`${result.platform}: ${result.artifact}`);
    result.details.forEach(function printDetail(detail) {
      options.ui.info(`  - ${detail}`);
    });
  });
  options.ui.outro(
    results.some(function isIos(result) {
      return result.platform === 'ios';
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
