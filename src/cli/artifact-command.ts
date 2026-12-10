import type { CliUi } from '#src/cli/ui';
import type { ManualBlocker } from '#src/preflight/manual-blockers';
import type { BuildPlanStep, BuildRequest, ReleaseReport } from '#src/release/build';
import {
  loadLaunchSettings,
  type LaunchSettings,
  type Platform,
} from '#src/settings/launch-settings';

export interface ArtifactCommandRequest {
  ui: CliUi;
  settingsPath?: string | undefined;
  platform?: Platform | undefined;
  yes: boolean;
  dryRun?: boolean;
}

interface ArtifactCommand {
  name: string;
  plan(
    settings: LaunchSettings,
    platforms: readonly Platform[],
  ): Promise<{
    steps: readonly BuildPlanStep[];
    manualBlockers: readonly ManualBlocker[];
  }>;
  run(request: BuildRequest): Promise<ReleaseReport[]>;
  done: string;
}

export async function runArtifactCommand(
  { ui, settingsPath, platform, yes, dryRun }: ArtifactCommandRequest,
  command: ArtifactCommand,
): Promise<void> {
  const settings = await loadLaunchSettings(settingsPath);
  const platforms = pickPlatforms(settings, platform);

  if (dryRun) {
    ui.intro(`launch ${command.name} --dry-run`);
    const plan = await command.plan(settings, platforms);
    for (const step of plan.steps) {
      ui.step(`${step.platform}: ${step.step} — ${step.detail}`);
    }
    for (const blocker of plan.manualBlockers) {
      ui.warn(`${blocker.code}: ${blocker.label} — ${blocker.detail}`);
    }
    ui.outro('Dry run only. No builds, uploads, or store changes were made.');
    return;
  }

  ui.intro(`launch ${command.name}`);
  const reports = await command.run({
    settings,
    platforms,
    dependencies: { yes, confirmation: ui },
  });
  for (const report of reports) {
    ui.step(`${report.platform}: ${report.artifact}`);
    for (const detail of report.details) {
      ui.step(`  - ${detail}`);
    }
  }
  ui.outro(command.done);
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
