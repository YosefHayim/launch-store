// The one release flow. Every step is visible here.

import { AppleClient, type AppleReleaseClient } from './apple/client.ts';
import { runDoctor, type DoctorCheck } from './doctor.ts';
import { ensureSigning, hasStoredIdentity } from './apple/signing.ts';
import { uploadIpa, waitForBuild, type UploadDependencies } from './apple/upload.ts';
import { compileAndroid, compileIos } from './build.ts';
import { createPlayClient, releaseToPlay, type PlayEditClient } from './google-play.ts';
import {
  readAppleCredentials,
  readGoogleCredentials,
  systemSecretRunner,
  type SecretRunner,
} from './keychain.ts';
import { readLiveStatus, type LiveStatus } from './live-status.ts';
import { systemRunner } from './command-runner.ts';
import { manualBlockersFor, type ManualBlocker } from './manual-blockers.ts';
import { readState, recordShip } from './launch-history.ts';
import type { AppleCredentials } from './apple/client.ts';
import type { CommandRunner } from './command-runner.ts';
import type { LaunchConfig, Platform } from './launch-settings.ts';
import type { SigningAssets } from './apple/signing.ts';

export interface ShipResult {
  platform: Platform;
  artifact: string;
  uploaded: boolean;
  submitted: boolean;
  details: string[];
}

export interface ShipConfirmation {
  confirm(message: string): Promise<boolean>;
}

export interface ShipDependencies {
  runner?: CommandRunner;
  secrets?: SecretRunner;
  yes?: boolean;
  confirmation?: ShipConfirmation;
  appleCredentials?: AppleCredentials;
  appleClient?: AppleReleaseClient;
  playServiceAccount?: (packageName: string) => Promise<string>;
  playClient?: (serviceAccountJson: string) => PlayEditClient;
  upload?: UploadDependencies;
  doctor?: (config: LaunchConfig) => Promise<DoctorCheck[]>;
}

export interface ShipOptions {
  config: LaunchConfig;
  platforms: readonly Platform[];
  dependencies?: ShipDependencies;
}

export interface ShipPlanStep {
  platform: Platform;
  step: string;
  detail: string;
}

export interface ShipPlan {
  platforms: Platform[];
  steps: ShipPlanStep[];
  checks: DoctorCheck[];
  live: LiveStatus;
  manualBlockers: ManualBlocker[];
}

export interface PlanDependencies {
  doctor?: (config: LaunchConfig) => Promise<DoctorCheck[]>;
  liveReader?: (config: LaunchConfig) => Promise<LiveStatus>;
}

/** A read-only preview: no builds, uploads, commits, submissions, or state writes. */
export async function planShip(
  config: LaunchConfig,
  platforms: readonly Platform[],
  dependencies: PlanDependencies = {},
): Promise<ShipPlan> {
  const checks = await (dependencies.doctor ?? runDoctor)(config);
  const live = await (dependencies.liveReader ?? readLiveStatus)(config);

  return {
    platforms: [...platforms],
    steps: platforms.flatMap(function planPlatform(platform): ShipPlanStep[] {
      if (platform == 'ios' && config.ios != null) {
        return [
          {
            platform,
            step: 'Build IPA',
            detail: `Archive scheme ${config.ios.scheme} and export a distribution IPA.`,
          },
          {
            platform,
            step: 'Upload build',
            detail: `Upload build ${String(config.ios.buildNumber)} for version ${config.ios.version}.`,
          },
          {
            platform,
            step: 'Submit for review',
            detail: `Attach the build to ${config.ios.version} and submit (${config.ios.releaseType ?? 'afterApproval'}).`,
          },
        ];
      }

      if (platform == 'android' && config.android != null) {
        return [
          { platform, step: 'Build AAB', detail: 'Run the Gradle release bundle task.' },
          {
            platform,
            step: 'Upload bundle',
            detail: `Release on track ${config.android.track} at ${describeFraction(config.android.rolloutFraction)}.`,
          },
          { platform, step: 'Commit release', detail: 'Validate and commit the Play edit.' },
        ];
      }

      return [];
    }),
    checks,
    live,
    manualBlockers: manualBlockersFor(config, checks),
  };
}

function describeFraction(fraction: number | undefined): string {
  return fraction == null ? '100%' : `${String(fraction * 100)}%`;
}

export async function ship(options: ShipOptions): Promise<ShipResult[]> {
  const dependencies = options.dependencies ?? {};
  const runner = dependencies.runner ?? systemRunner;
  const results: ShipResult[] = [];
  let signing: SigningAssets | undefined;

  await preflight(options.config, dependencies);
  await confirmShip(dependencies, 'Build and submit this release?');

  for (const platform of options.platforms) {
    if (platform == 'ios') {
      const app = requireIosConfig(options.config);
      // Each release must finish before the next one starts.
      // biome-ignore lint/performance/noAwaitInLoops: releases are intentionally sequential.
      const shipped = await shipIos(app, dependencies, runner, signing);

      results.push(shipped.result);
      signing = shipped.signing;

      continue;
    }

    if (platform == 'android') {
      const app = requireAndroidConfig(options.config);
      const result = await shipAndroid(app, dependencies, runner);

      results.push(result);

      continue;
    }

    throw new Error('Unknown platform.');
  }

  await recordShip(options.config.projectPath, results, signing);

  return results;
}

async function preflight(config: LaunchConfig, dependencies: ShipDependencies): Promise<void> {
  const checks = await (dependencies.doctor ?? runDoctor)(config);
  const failures = checks.filter(function checkFailed(check) {
    return check.status == 'fail';
  });
  const failuresFound = failures.length > 0;

  if (failuresFound) {
    const details = failures
      .map(function describe(check) {
        return `- ${check.label}: ${check.detail}`;
      })
      .join('\n');

    throw new Error(`Preflight failed:\n${details}`);
  }
}

async function shipIos(
  app: NonNullable<LaunchConfig['ios']>,
  dependencies: ShipDependencies,
  runner: CommandRunner,
  existingSigning: SigningAssets | undefined,
): Promise<{ result: ShipResult; signing: SigningAssets }> {
  let client = dependencies.appleClient;

  if (client == null) {
    const credentials = dependencies.appleCredentials ?? (await readAppleCredentials());

    client = new AppleClient(credentials);
  }

  const appleApp = await client.findApp(app.bundleId);
  const stored = await readState(app.projectPath);
  const previous = stored.signing?.ios;
  const secrets = dependencies.secrets ?? systemSecretRunner;
  let signingSource = existingSigning;

  if (previous != null) {
    const identityAvailable = await hasStoredIdentity(previous.identityAccount, secrets);

    if (identityAvailable) {
      signingSource = previous;
    }
  }

  const signing = await ensureSigning(
    client,
    { appName: app.name, bundleId: app.bundleId, version: app.version },
    { runner, secrets },
    signingSource,
  );
  const ipaPath = await compileIos(app, signing, runner);

  await uploadIpa(
    client,
    {
      appId: appleApp.id,
      bundleId: app.bundleId,
      version: app.version,
      buildNumber: app.buildNumber,
      ipaPath,
    },
    dependencies.upload,
  );

  const build = await waitForBuild(
    client,
    appleApp.id,
    app.version,
    app.buildNumber,
    dependencies.upload,
  );
  const versionId = await client.ensureVersion(
    appleApp.id,
    app.version,
    build.id,
    app.releaseType ?? 'afterApproval',
  );

  await client.submitForReview(appleApp.id, versionId);

  return {
    signing,
    result: {
      platform: 'ios',
      artifact: ipaPath,
      uploaded: true,
      submitted: true,
      details: [
        `Bundle ID ${app.bundleId} ready`,
        `Certificate ${signing.certificateName}`,
        `Profile ${signing.profileName}`,
        `Build ${String(app.buildNumber)} processed`,
        `Review submission ${versionId}`,
      ],
    },
  };
}

async function shipAndroid(
  app: NonNullable<LaunchConfig['android']>,
  dependencies: ShipDependencies,
  runner: CommandRunner,
): Promise<ShipResult> {
  const serviceAccountSupplier = dependencies.playServiceAccount;
  let serviceAccountJson: string;

  if (serviceAccountSupplier == null) {
    serviceAccountJson = await readGoogleCredentials(app.packageName);
  } else {
    serviceAccountJson = await serviceAccountSupplier(app.packageName);
  }

  const aabPath = await compileAndroid(app, runner);
  const playClientFactory = dependencies.playClient ?? createPlayClient;
  const client = playClientFactory(serviceAccountJson);
  const versionCode = await releaseToPlay(client, {
    app,
    aabPath,
    serviceAccountJson,
  });

  return {
    platform: 'android',
    artifact: aabPath,
    uploaded: true,
    submitted: true,
    details: [
      `Package ${app.packageName} ready`,
      `Version code ${versionCode}`,
      `Track ${app.track}`,
    ],
  };
}

function requireIosConfig(config: LaunchConfig): NonNullable<LaunchConfig['ios']> {
  if (config.ios != null) {
    return config.ios;
  }

  throw new Error('launch.config.ts has no ios block.');
}

function requireAndroidConfig(config: LaunchConfig): NonNullable<LaunchConfig['android']> {
  if (config.android != null) {
    return config.android;
  }

  throw new Error('launch.config.ts has no android block.');
}

async function confirmShip(dependencies: ShipDependencies, message: string): Promise<void> {
  if (dependencies.yes) {
    return;
  }

  if (dependencies.confirmation == null) {
    throw new Error('Confirmation is required. Pass --yes or inject a confirmation handler.');
  }

  const approved = await dependencies.confirmation.confirm(message);

  if (!approved) {
    throw new Error('Cancelled.');
  }
}
