import { loadConfig } from '../launch-settings.ts';
import { readLiveStatus, type LiveStatus } from '../live-status.ts';
import { manualBlockersFor } from '../manual-blockers.ts';
import { readState, type LaunchState } from '../launch-history.ts';
import type { LaunchConfig } from '../launch-settings.ts';
import { writeJsonEnvelope } from '../unknown-fields.ts';
import type { CliUi } from './ui.ts';

export interface StatusCommandOptions {
  ui: CliUi;
  out?: (message: string) => void;
  json?: boolean;
  live?: boolean;
  readiness?: boolean;
  config?: LaunchConfig;
  configPath?: string;
  stateReader?: (projectPath: string) => Promise<LaunchState>;
  liveReader?: (config: LaunchConfig) => Promise<LiveStatus>;
}

export async function runStatusCommand(options: StatusCommandOptions): Promise<void> {
  const config = options.config ?? (await loadConfig(options.configPath));
  const stateReader = options.stateReader ?? readState;
  const state = await stateReader(config.projectPath);
  const blockers = manualBlockersFor(config);
  const live = options.live == true ? await (options.liveReader ?? readLiveStatus)(config) : null;
  const mode = options.readiness == true ? 'readiness' : options.live == true ? 'live' : 'local';

  if (options.json == true) {
    const out = options.out ?? console.log;

    writeJsonEnvelope(out, 'status', {
      mode,
      local: state.lastShip ?? null,
      live,
      manualBlockers: blockers,
    });

    return;
  }

  options.ui.intro('launch status');

  if (options.readiness == true) {
    blockers.forEach(function printBlocker(blocker) {
      options.ui.warn(`${blocker.code}: ${blocker.label} — ${blocker.detail}`);
    });
    options.ui.outro(
      blockers.length == 0
        ? 'No manual blockers found.'
        : `${String(blockers.length)} manual step(s) remain.`,
    );

    return;
  }

  printLocalState(options.ui, state);

  if (live != null) {
    printLiveState(options.ui, live);
  }

  options.ui.outro('Done.');
}

function printLocalState(ui: CliUi, state: LaunchState): void {
  if (state.lastShip == null) {
    ui.warn('No ships recorded yet.');
    return;
  }

  ui.info(`Last ship: ${state.lastShip.at}`);
  state.lastShip.results.forEach(function print(result) {
    ui.info(
      `${result.platform}: ${result.artifact} — ${result.submitted ? 'submitted' : 'uploaded'}`,
    );
    result.details.forEach(function printDetail(detail) {
      ui.info(`  - ${detail}`);
    });
  });
}

function printLiveState(ui: CliUi, live: LiveStatus): void {
  if (live.ios != null) {
    ui.info(
      `iOS ${live.ios.version ?? 'unknown'}: ${live.ios.appStoreState ?? 'unknown'}` +
        ` · build ${live.ios.buildNumber ?? 'none'} (${live.ios.buildProcessingState ?? 'unknown'})`,
    );
  }

  if (live.android != null) {
    ui.info(`Android ${live.android.track}: ${describePlayReleases(live.android)}`);
  }
}

function describePlayReleases(status: {
  releases: { status: string; versionCodes: string[] }[];
}): string {
  if (status.releases.length == 0) {
    return 'no active releases';
  }

  return status.releases
    .map(function describe(release) {
      return `${release.status} ${release.versionCodes.join(', ')}`;
    })
    .join(' · ');
}
