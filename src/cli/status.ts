import { loadConfig } from '../config.ts';
import { readState } from '../state.ts';
import type { CliUi } from './ui.ts';

export interface StatusCommandOptions {
  ui: CliUi;
  configPath?: string;
}

export async function runStatusCommand(options: StatusCommandOptions): Promise<void> {
  const config = await loadConfig(options.configPath);
  const state = await readState(config.projectPath);
  options.ui.intro('launch status');

  if (state.lastShip == null) {
    options.ui.warn('No ships recorded yet.');
    options.ui.outro('Run launch ship when ready.');

    return;
  }

  options.ui.info(`Last ship: ${state.lastShip.at}`);
  state.lastShip.results.forEach(function print(result) {
    options.ui.info(
      `${result.platform}: ${result.artifact} — ${result.submitted ? 'submitted' : 'uploaded'}`,
    );
    result.details.forEach(function printDetail(detail) {
      options.ui.info(`  - ${detail}`);
    });
  });
  options.ui.outro('Done.');
}
