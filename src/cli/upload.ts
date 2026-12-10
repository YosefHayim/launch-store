import { runArtifactCommand, type ArtifactCommandRequest } from '#src/cli/artifact-command';
import { planUpload, uploadApp } from '#src/release/upload';

export function runUploadCommand(request: ArtifactCommandRequest): Promise<void> {
  return runArtifactCommand(request, {
    name: 'upload',
    plan: planUpload,
    run: uploadApp,
    done: 'Uploaded for testing. Run launch submit when you are ready for review.',
  });
}
