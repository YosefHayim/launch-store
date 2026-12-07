// The one release flow. Every step is visible here.

import {
  createAppleClient,
  type AppleCredentials,
  type AppleReleaseClient,
} from './apple/client.ts';
import { ensureSigning, hasStoredIdentity } from './apple/signing.ts';
import type { SigningAssets } from './apple/signing.ts';
import { uploadIpa, waitForBuild, type IpaUploadDependencies } from './apple/upload.ts';
import { compileAndroid, compileIos } from './build.ts';
import { childProcessRunner } from './command-runner.ts';
import type { CommandRunner } from './command-runner.ts';
import { runDoctor, type DoctorCheck } from './doctor.ts';
import { createPlayClient, releaseToPlay, type PlayEditClient } from './google-play.ts';
import { loadGoogleCredentials, macosKeychainRunner, type KeychainRunner } from './keychain.ts';
import { loadLaunchHistory, saveLastShip } from './launch-history.ts';
import { requireAndroidApp, requireIosApp } from './launch-settings.ts';
import type {
  AndroidAppSettings,
  IosAppSettings,
  LaunchSettings,
  Platform,
} from './launch-settings.ts';
import { getLiveStatus, type LiveStatus } from './live-status.ts';
import { listManualBlockers, type ManualBlocker } from './manual-blockers.ts';

export interface ShipReport {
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
  secrets?: KeychainRunner;
  yes?: boolean;
  confirmation?: ShipConfirmation;
  appleCredentials?: AppleCredentials;
  appleClient?: AppleReleaseClient;
  loadServiceAccountKey?: (packageName: string) => Promise<string>;
  createPlayEditClient?: (serviceAccountKey: string) => PlayEditClient;
  upload?: IpaUploadDependencies;
  doctor?: (settings: LaunchSettings) => Promise<DoctorCheck[]>;
}

export interface ShipRequest {
  settings: LaunchSettings;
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

export interface ShipPlanDependencies {
  doctor?: (settings: LaunchSettings) => Promise<DoctorCheck[]>;
  liveReader?: (settings: LaunchSettings) => Promise<LiveStatus>;
}

interface ShippedIosRelease {
  shipReport: ShipReport;
  signing: SigningAssets;
}

/** A read-only preview: no builds, uploads, commits, submissions, or state writes. */
export async function planShip(
  settings: LaunchSettings,
  platforms: readonly Platform[],
  dependencies: ShipPlanDependencies = {},
): Promise<ShipPlan> {
  const runChecks = dependencies.doctor ?? runDoctor;
  const checks = await runChecks(settings);
  const loadLiveStatus = dependencies.liveReader ?? getLiveStatus;
  const live = await loadLiveStatus(settings);
  const steps = platforms.flatMap(function listPlatformSteps(platform) {
    const isIosPlatform = platform == 'ios';

    if (isIosPlatform) {
      return listIosShipSteps(settings.ios);
    }

    return listAndroidShipSteps(settings.android);
  });

  return {
    platforms: [...platforms],
    steps,
    checks,
    live,
    manualBlockers: listManualBlockers(settings, checks),
  };
}

function listIosShipSteps(iosApp: IosAppSettings | undefined): ShipPlanStep[] {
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

function listAndroidShipSteps(androidApp: AndroidAppSettings | undefined): ShipPlanStep[] {
  const hasNoAndroidApp = androidApp == null;

  if (hasNoAndroidApp) {
    return [];
  }

  return [
    { platform: 'android', step: 'Build AAB', detail: 'Run the Gradle release bundle task.' },
    {
      platform: 'android',
      step: 'Upload bundle',
      detail: `Release on track ${androidApp.track} at ${describeRolloutPercent(androidApp.rolloutFraction)}.`,
    },
    { platform: 'android', step: 'Commit release', detail: 'Validate and commit the Play edit.' },
  ];
}

function describeRolloutPercent(fraction: number | undefined): string {
  const isFullRollout = fraction == null;

  if (isFullRollout) {
    return '100%';
  }

  return `${String(fraction * 100)}%`;
}

export async function ship(shipRequest: ShipRequest): Promise<ShipReport[]> {
  const dependencies = shipRequest.dependencies ?? {};
  const runner = dependencies.runner ?? childProcessRunner;
  const shipReports: ShipReport[] = [];
  let signing: SigningAssets | undefined;

  await requirePassingChecks(shipRequest.settings, dependencies);
  await confirmShip(dependencies, 'Build and submit this release?');

  // Each release must finish before the next one starts.
  for (const platform of shipRequest.platforms) {
    switch (platform) {
      case 'ios': {
        const iosApp = requireIosApp(shipRequest.settings);
        // biome-ignore lint/performance/noAwaitInLoops: releases are intentionally sequential.
        const shippedIos = await shipIos(iosApp, dependencies, runner, signing);

        shipReports.push(shippedIos.shipReport);
        signing = shippedIos.signing;
        break;
      }
      case 'android': {
        const androidApp = requireAndroidApp(shipRequest.settings);
        const shippedAndroid = await shipAndroid(androidApp, dependencies, runner);

        shipReports.push(shippedAndroid);
        break;
      }
      default:
        throw new Error('Unknown platform.');
    }
  }

  await saveLastShip(shipRequest.settings.projectPath, shipReports, signing);

  return shipReports;
}

async function requirePassingChecks(
  settings: LaunchSettings,
  dependencies: ShipDependencies,
): Promise<void> {
  const runChecks = dependencies.doctor ?? runDoctor;
  const checks = await runChecks(settings);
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
  app: IosAppSettings,
  dependencies: ShipDependencies,
  runner: CommandRunner,
  existingSigning: SigningAssets | undefined,
): Promise<ShippedIosRelease> {
  const client =
    dependencies.appleClient ?? (await createAppleClient(dependencies.appleCredentials));
  const appleApp = await client.findApp(app.bundleId);
  const secrets = dependencies.secrets ?? macosKeychainRunner;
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
  secrets: KeychainRunner,
  existingSigning: SigningAssets | undefined,
): Promise<SigningAssets | undefined> {
  const launchHistory = await loadLaunchHistory(projectPath);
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
  app: AndroidAppSettings,
  dependencies: ShipDependencies,
  runner: CommandRunner,
): Promise<ShipReport> {
  const loadServiceAccountKey = dependencies.loadServiceAccountKey ?? loadGoogleCredentials;
  const serviceAccountKey = await loadServiceAccountKey(app.packageName);
  const aabPath = await compileAndroid(app, runner);
  const createPlayEditClient = dependencies.createPlayEditClient ?? createPlayClient;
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
