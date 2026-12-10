import { runArtifactCommand, type ArtifactCommandRequest } from '#src/cli/artifact-command';
import { buildApp, planBuild } from '#src/release/build';

export function runBuildCommand(request: ArtifactCommandRequest): Promise<void> {
  return runArtifactCommand(request, {
    name: 'build',
    plan: planBuild,
    run: buildApp,
    done: 'Build complete. No artifacts were uploaded.',
  });
}
