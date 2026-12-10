// Deliver a signed build to TestFlight or the Play internal track. launch submit sends it on.
import { uploadIpa, waitForBuild, type IpaUploadDependencies } from '#src/apple/upload';
import type { SigningAssets } from '#src/apple/signing';
import { PLAY_INTERNAL_TRACK, releaseToPlay } from '#src/google-play/play-releases';
import { runDoctor, type DoctorCheck } from '#src/preflight/doctor';
import { listManualBlockers, type ManualBlocker } from '#src/preflight/manual-blockers';
import {
  buildArtifacts,
  planBuildSteps,
  type AndroidArtifact,
  type BuildDependencies,
  type BuildPlanDependencies,
  type BuildPlanStep,
  type BuildRequest,
  type IosArtifact,
  type ReleaseReport,
} from '#src/release/build';
import { findAndroidMappingFile } from '#src/release/compile-app';
import { saveLastUpload } from '#src/release/launch-history';
import { getLiveStatus, type LiveStatus } from '#src/release/live-status';
import type { LaunchSettings, Platform } from '#src/settings/launch-settings';

export type UploadReport = ReleaseReport;
export type UploadPlanStep = BuildPlanStep;

export interface UploadDependencies extends BuildDependencies {
  upload?: IpaUploadDependencies;
}

export interface UploadRequest extends BuildRequest {
  dependencies?: UploadDependencies;
}

export interface UploadPlan {
  platforms: Platform[];
  steps: UploadPlanStep[];
  checks: DoctorCheck[];
  live: LiveStatus;
  manualBlockers: ManualBlocker[];
}

export interface UploadPlanDependencies extends BuildPlanDependencies {
  liveReader?: (settings: LaunchSettings) => Promise<LiveStatus>;
}

/** A read-only preview: no builds, uploads, commits, submissions, or state writes. */
export async function planUpload(
  settings: LaunchSettings,
  platforms: readonly Platform[],
  dependencies: UploadPlanDependencies = {},
): Promise<UploadPlan> {
  const checks = await (dependencies.doctor ?? runDoctor)(settings);
  const live = await (dependencies.liveReader ?? getLiveStatus)(settings);
  const { prebuildSteps, builds } = await planBuildSteps(
    settings,
    platforms,
    dependencies.buildNumberReader,
  );
  const steps = [...prebuildSteps];

  for (const { step, number, version } of builds) {
    steps.push(step);
    if (step.platform == 'ios') {
      steps.push(
        {
          platform: 'ios',
          step: 'Upload build',
          detail: `Upload build ${String(number)} for version ${version}.`,
        },
        {
          platform: 'ios',
          step: 'Wait for processing',
          detail: 'Wait until App Store Connect processes the build; it then shows in TestFlight.',
        },
      );
    } else {
      steps.push(
        {
          platform: 'android',
          step: 'Upload bundle',
          detail: `Upload version code ${String(number)} to the ${PLAY_INTERNAL_TRACK} track.`,
        },
        {
          platform: 'android',
          step: 'Commit release',
          detail: 'Validate and commit the Play edit.',
        },
      );
    }
  }

  return {
    platforms: [...platforms],
    steps,
    checks,
    live,
    manualBlockers: listManualBlockers(settings, checks),
  };
}

export async function uploadApp(request: UploadRequest): Promise<UploadReport[]> {
  const reports: UploadReport[] = [];
  let signing: SigningAssets | undefined;

  for await (const build of buildArtifacts(request, 'Build and upload this release?')) {
    if (build.platform == 'ios') {
      reports.push(await uploadIos(build, request.dependencies?.upload));
      signing = build.signing;
    } else {
      reports.push(await uploadAndroid(build));
    }
  }

  await saveLastUpload(request.settings.projectPath, reports, signing);
  return reports;
}

async function uploadIos(
  { client, appId, signing, buildNumber, artifact, app }: IosArtifact,
  dependencies: IpaUploadDependencies | undefined,
): Promise<UploadReport> {
  await uploadIpa(
    client,
    {
      appId,
      bundleId: app.bundleId,
      version: app.version,
      buildNumber,
      ipaPath: artifact,
    },
    dependencies,
  );

  const build = await waitForBuild(client, appId, app.version, buildNumber, dependencies);
  return {
    platform: 'ios',
    artifact,
    uploaded: true,
    submitted: false,
    details: [
      `Bundle ID ${app.bundleId} ready`,
      `Certificate ${signing.certificateName}`,
      `Profile ${signing.profileName}`,
      `Build ${String(buildNumber)} processed (${build.id}), in TestFlight`,
    ],
  };
}

async function uploadAndroid({
  play,
  artifact,
  versionCode: nextVersionCode,
  app,
}: AndroidArtifact): Promise<UploadReport> {
  const mappingPath = await findAndroidMappingFile(app);
  const versionCode = await releaseToPlay(play, {
    app,
    aabPath: artifact,
    mappingPath,
    versionCode: nextVersionCode,
  });
  const details = [
    `Package ${app.packageName} ready`,
    `Version code ${versionCode}`,
    `Track ${PLAY_INTERNAL_TRACK}`,
  ];
  if (mappingPath != null) {
    details.push(`R8 mapping file ${mappingPath} uploaded for crash reports`);
  }

  return { platform: 'android', artifact, uploaded: true, submitted: false, details };
}
