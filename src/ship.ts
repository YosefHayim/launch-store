// The one release flow. Every step is visible here.

import {
  createAppleClient,
  type AppleCredentials,
  type AppleReleaseClient,
} from './apple/client.ts';
import { ensureSigning, hasStoredIdentity } from './apple/signing.ts';
import type { SigningAssets } from './apple/signing.ts';
import { uploadIpa, waitForBuild, type UploadDependencies } from './apple/upload.ts';
import { compileAndroid, compileIos } from './build.ts';
import { systemRunner } from './command-runner.ts';
import type { CommandRunner } from './command-runner.ts';
import { runDoctor, type DoctorCheck } from './doctor.ts';
import { createPlayClient, releaseToPlay, type PlayEditClient } from './google-play.ts';
import { readGoogleCredentials, systemSecretRunner, type SecretRunner } from './keychain.ts';
import { readState, recordShip } from './launch-history.ts';
import { requireAndroidApp, requireIosApp } from './launch-settings.ts';
import type { AndroidConfig, IosConfig, LaunchConfig, Platform } from './launch-settings.ts';
import { readLiveStatus, type LiveStatus } from './live-status.ts';
import { manualBlockersFor, type ManualBlocker } from './manual-blockers.ts';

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

interface ShippedIosRelease {
  shipReport: ShipResult;
  signing: SigningAssets;
}

/** A read-only preview: no builds, uploads, commits, submissions, or state writes. */
export async function planShip(
  config: LaunchConfig,
  platforms: readonly Platform[],
  dependencies: PlanDependencies = {},
): Promise<ShipPlan> {
  const runChecks = dependencies.doctor ?? runDoctor;
  const checks = await runChecks(config);
  const loadLiveStatus = dependencies.liveReader ?? readLiveStatus;
  const live = await loadLiveStatus(config);
  const steps = platforms.flatMap(function listPlatformSteps(platform) {
    const isIosPlatform = platform == 'ios';

    if (isIosPlatform) {
      return listIosShipSteps(config.ios);
    }

    return listAndroidShipSteps(config.android);
  });

  return {
    platforms: [...platforms],
    steps,
    checks,
    live,
    manualBlockers: manualBlockersFor(config, checks),
  };
}

function listIosShipSteps(iosApp: IosConfig | undefined): ShipPlanStep[] {
  const hasNoIosApp = iosApp == null;

  if (hasNoIosApp) {
    return [];
  }

  return [
    {
      platform: 'ios',
      step: 'Build IPA',
      detail: `Archive scheme ${iosApp.scheme} and export a distribution IPA.`,
    },
    {
      platform: 'ios',
      step: 'Upload build',
      detail: `Upload build ${String(iosApp.buildNumber)} for version ${iosApp.version}.`,
    },
    {
      platform: 'ios',
      step: 'Submit for review',
      detail: `Attach the build to ${iosApp.version} and submit (${iosApp.releaseType ?? 'afterApproval'}).`,
    },
  ];
}

function listAndroidShipSteps(androidApp: AndroidConfig | undefined): ShipPlanStep[] {
  const hasNoAndroidApp = androidApp == null;

  if (hasNoAndroidApp) {
    return [];
  }

  return [
    { platform: 'android', step: 'Build AAB', detail: 'Run the Gradle release bundle task.' },
    {
      platform: 'android',
      step: 'Upload bundle',
      detail: `Release on track ${androidApp.track} at ${describeFraction(androidApp.rolloutFraction)}.`,
    },
    { platform: 'android', step: 'Commit release', detail: 'Validate and commit the Play edit.' },
  ];
}

function describeFraction(fraction: number | undefined): string {
  const isFullRollout = fraction == null;

  if (isFullRollout) {
    return '100%';
  }

  return `${String(fraction * 100)}%`;
}

export async function ship(options: ShipOptions): Promise<ShipResult[]> {
  const dependencies = options.dependencies ?? {};
  const runner = dependencies.runner ?? systemRunner;
  const shipReports: ShipResult[] = [];
  let signing: SigningAssets | undefined;

  await preflight(options.config, dependencies);
  await confirmShip(dependencies, 'Build and submit this release?');

  // Each release must finish before the next one starts.
  for (const platform of options.platforms) {
    switch (platform) {
      case 'ios': {
        const iosApp = requireIosApp(options.config);
        // biome-ignore lint/performance/noAwaitInLoops: releases are intentionally sequential.
        const shippedIos = await shipIos(iosApp, dependencies, runner, signing);

        shipReports.push(shippedIos.shipReport);
        signing = shippedIos.signing;
        break;
      }
      case 'android': {
        const androidApp = requireAndroidApp(options.config);
        const shippedAndroid = await shipAndroid(androidApp, dependencies, runner);

        shipReports.push(shippedAndroid);
        break;
      }
      default:
        throw new Error('Unknown platform.');
    }
  }

  await recordShip(options.config.projectPath, shipReports, signing);

  return shipReports;
}

async function preflight(config: LaunchConfig, dependencies: ShipDependencies): Promise<void> {
  const runChecks = dependencies.doctor ?? runDoctor;
  const checks = await runChecks(config);
  const filteringFailedChecks = checks.filter(function hasCheckFailed(check) {
    return check.status == 'fail';
  });
  const hasFailedChecks = filteringFailedChecks.length > 0;

  if (hasFailedChecks) {
    const failureLines = filteringFailedChecks
      .map(function describeFailedCheck(check) {
        return `- ${check.label}: ${check.detail}`;
      })
      .join('\n');

    throw new Error(`Preflight failed:\n${failureLines}`);
  }
}

async function shipIos(
  app: IosConfig,
  dependencies: ShipDependencies,
  runner: CommandRunner,
  existingSigning: SigningAssets | undefined,
): Promise<ShippedIosRelease> {
  const client =
    dependencies.appleClient ?? (await createAppleClient(dependencies.appleCredentials));
  const appleApp = await client.findApp(app.bundleId);
  const secrets = dependencies.secrets ?? systemSecretRunner;
  const signingToReuse = await pickSigningToReuse(app.projectPath, secrets, existingSigning);
  const signing = await ensureSigning(
    client,
    { appName: app.name, bundleId: app.bundleId },
    { runner, secrets },
    signingToReuse,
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
    shipReport: {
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

/** Reuses the signing saved by the last ship when its identity is still in the keychain. */
async function pickSigningToReuse(
  projectPath: string,
  secrets: SecretRunner,
  existingSigning: SigningAssets | undefined,
): Promise<SigningAssets | undefined> {
  const launchHistory = await readState(projectPath);
  const savedSigning = launchHistory.signing?.ios;
  const hasNoSavedSigning = savedSigning == null;

  if (hasNoSavedSigning) {
    return existingSigning;
  }

  const hasSavedIdentity = await hasStoredIdentity(savedSigning.identityAccount, secrets);

  if (hasSavedIdentity) {
    return savedSigning;
  }

  return existingSigning;
}

async function shipAndroid(
  app: AndroidConfig,
  dependencies: ShipDependencies,
  runner: CommandRunner,
): Promise<ShipResult> {
  const loadServiceAccountKey = dependencies.playServiceAccount ?? readGoogleCredentials;
  const serviceAccountKey = await loadServiceAccountKey(app.packageName);
  const aabPath = await compileAndroid(app, runner);
  const createPlayEditClient = dependencies.playClient ?? createPlayClient;
  const versionCode = await releaseToPlay(createPlayEditClient(serviceAccountKey), {
    app,
    aabPath,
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

async function confirmShip(dependencies: ShipDependencies, message: string): Promise<void> {
  const isAlreadyConfirmed = dependencies.yes == true;

  if (isAlreadyConfirmed) {
    return;
  }

  const confirmation = dependencies.confirmation;
  const hasNoConfirmation = confirmation == null;

  if (hasNoConfirmation) {
    throw new Error('Confirmation is required. Pass --yes or inject a confirmation handler.');
  }

  const isApproved = await confirmation.confirm(message);

  if (!isApproved) {
    throw new Error('Cancelled.');
  }
}
