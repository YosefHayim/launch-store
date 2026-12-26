// launch upload: build, sign, and upload. iOS stops once the build is processed and in
// TestFlight; Android stops on the Play internal track. launch submit sends it on.

import {
  createAppleClient,
  type AppleCredentials,
  type AppleReleaseClient,
} from '#src/apple/client';
import { ensureSigning, hasStoredIdentity } from '#src/apple/signing';
import type { SigningAssets } from '#src/apple/signing';
import { uploadIpa, waitForBuild, type IpaUploadDependencies } from '#src/apple/upload';
import { compileAndroid, compileIos, findAndroidMappingFile } from '#src/release/compile-app';
import { childProcessRunner } from '#src/command-runner';
import { confirmChange, type ChangeConfirmation } from '#src/confirm-change';
import type { CommandRunner } from '#src/command-runner';
import { runDoctor, type DoctorCheck } from '#src/preflight/doctor';
import { createMissingNativeFolders, listFoldersToCreate } from '#src/release/expo-prebuild';
import {
  createPlayClient,
  PLAY_INTERNAL_TRACK,
  releaseToPlay,
  type PlayEditClient,
} from '#src/google-play/releases';
import {
  loadGoogleCredentials,
  loadUploadKeystore,
  macosKeychainRunner,
  type KeychainRunner,
} from '#src/keychain';
import { loadLaunchHistory, saveLastUpload } from '#src/release/launch-history';
import { requireAndroidApp, requireIosApp } from '#src/settings/launch-settings';
import type {
  AndroidAppSettings,
  IosAppSettings,
  LaunchSettings,
  Platform,
} from '#src/settings/launch-settings';
import { getLiveStatus, type LiveStatus } from '#src/release/live-status';
import {
  findNextIosBuildNumber,
  findNextPlayVersionCode,
  listNextBuildNumbers,
  type NextBuildNumbers,
} from '#src/release/build-numbers';
import { listManualBlockers, type ManualBlocker } from '#src/preflight/manual-blockers';

export interface UploadReport {
  platform: Platform;
  artifact: string;
  uploaded: boolean;
  submitted: boolean;
  details: string[];
}

export interface UploadDependencies {
  runner?: CommandRunner;
  secrets?: KeychainRunner;
  yes?: boolean;
  confirmation?: ChangeConfirmation;
  appleCredentials?: AppleCredentials;
  appleClient?: AppleReleaseClient;
  loadServiceAccountKey?: (packageName: string) => Promise<string>;
  createPlayEditClient?: (serviceAccountKey: string) => PlayEditClient;
  upload?: IpaUploadDependencies;
  doctor?: (settings: LaunchSettings) => Promise<DoctorCheck[]>;
}

export interface UploadRequest {
  settings: LaunchSettings;
  platforms: readonly Platform[];
  dependencies?: UploadDependencies;
}

export interface UploadPlanStep {
  platform: Platform;
  step: string;
  detail: string;
}

export interface UploadPlan {
  platforms: Platform[];
  steps: UploadPlanStep[];
  checks: DoctorCheck[];
  live: LiveStatus;
  manualBlockers: ManualBlocker[];
}

export interface UploadPlanDependencies {
  doctor?: (settings: LaunchSettings) => Promise<DoctorCheck[]>;
  liveReader?: (settings: LaunchSettings) => Promise<LiveStatus>;
  buildNumberReader?: (settings: LaunchSettings) => Promise<NextBuildNumbers>;
}

/** The settings, which say where .launch keeps the saved signing, and the signing this run already made. */
interface SigningHistory {
  settings: LaunchSettings;
  existingSigning: SigningAssets | undefined;
}

interface UploadedIosBuild {
  uploadReport: UploadReport;
  signing: SigningAssets;
}

/** Keeps only the chosen platforms, so preflight never checks an app the user did not pick. */
function selectPlatformSettings(
  settings: LaunchSettings,
  platforms: readonly Platform[],
): LaunchSettings {
  const { ios: _iosApp, android: _androidApp, ...sharedSettings } = settings;
  const selectedSettings: LaunchSettings = sharedSettings;
  const isIosSelected = platforms.includes('ios');

  if (isIosSelected) {
    selectedSettings.ios = requireIosApp(settings);
  }

  const isAndroidSelected = platforms.includes('android');

  if (isAndroidSelected) {
    selectedSettings.android = requireAndroidApp(settings);
  }

  return selectedSettings;
}

/** A read-only preview: no builds, uploads, commits, submissions, or state writes. */
export async function planUpload(
  settings: LaunchSettings,
  platforms: readonly Platform[],
  dependencies: UploadPlanDependencies = {},
): Promise<UploadPlan> {
  const selected = selectPlatformSettings(settings, platforms);
  const runChecks = dependencies.doctor ?? runDoctor;
  const checks = await runChecks(selected);
  const loadLiveStatus = dependencies.liveReader ?? getLiveStatus;
  const live = await loadLiveStatus(selected);
  const findNextBuildNumbers = dependencies.buildNumberReader ?? listNextBuildNumbers;
  const nextBuildNumbers = await findNextBuildNumbers(selected);
  const foldersToCreate = await listFoldersToCreate(settings, platforms);
  const prebuildSteps = foldersToCreate.map(function describePrebuildStep(nativeFolder) {
    return {
      platform: nativeFolder.platform,
      step: 'Create native project',
      detail: `Ask, then run Expo prebuild --platform ${nativeFolder.platform} in ${nativeFolder.appProjectPath} to create ${nativeFolder.folderPath}.`,
    };
  });
  const buildSteps = platforms.flatMap(function listPlatformSteps(platform) {
    if (platform == 'ios') {
      return listIosUploadSteps(settings.ios, nextBuildNumbers.ios);
    }

    return listAndroidUploadSteps(settings.android, nextBuildNumbers.android);
  });

  return {
    platforms: [...platforms],
    steps: [...prebuildSteps, ...buildSteps],
    checks,
    live,
    manualBlockers: listManualBlockers(selected, checks),
  };
}

function listIosUploadSteps(
  iosApp: IosAppSettings | undefined,
  buildNumber: number | null,
): UploadPlanStep[] {
  const hasNoIosApp = iosApp == null || buildNumber == null;

  if (hasNoIosApp) {
    return [];
  }

  return [
    {
      platform: 'ios',
      step: 'Build IPA',
      detail: `Stamp version ${iosApp.version} and build ${String(buildNumber)}, archive scheme ${iosApp.scheme}, and export a distribution IPA.`,
    },
    {
      platform: 'ios',
      step: 'Upload build',
      detail: `Upload build ${String(buildNumber)} for version ${iosApp.version}.`,
    },
    {
      platform: 'ios',
      step: 'Wait for processing',
      detail: 'Wait until App Store Connect processes the build; it then shows in TestFlight.',
    },
  ];
}

function listAndroidUploadSteps(
  androidApp: AndroidAppSettings | undefined,
  versionCode: number | null,
): UploadPlanStep[] {
  const hasNoAndroidApp = androidApp == null || versionCode == null;

  if (hasNoAndroidApp) {
    return [];
  }

  return [
    {
      platform: 'android',
      step: 'Build AAB',
      detail: `Stamp version ${androidApp.version} and version code ${String(versionCode)} in build.gradle, then run the Gradle release bundle task.`,
    },
    {
      platform: 'android',
      step: 'Upload bundle',
      detail: `Upload version code ${String(versionCode)} to the ${PLAY_INTERNAL_TRACK} track.`,
    },
    { platform: 'android', step: 'Commit release', detail: 'Validate and commit the Play edit.' },
  ];
}

export async function uploadApp(uploadRequest: UploadRequest): Promise<UploadReport[]> {
  const dependencies = uploadRequest.dependencies ?? {};
  const runner = dependencies.runner ?? childProcessRunner;
  const uploadReports: UploadReport[] = [];
  let signing: SigningAssets | undefined;

  await requirePassingChecks(
    selectPlatformSettings(uploadRequest.settings, uploadRequest.platforms),
    dependencies,
  );
  await createMissingNativeFolders(uploadRequest.settings, uploadRequest.platforms, {
    runner,
    yes: dependencies.yes == true,
    confirmation: dependencies.confirmation,
  });
  await confirmChange(
    { yes: dependencies.yes == true, confirmation: dependencies.confirmation },
    'Build and upload this release?',
  );

  // Each release must finish before the next one starts.
  for (const platform of uploadRequest.platforms) {
    switch (platform) {
      case 'ios': {
        const iosApp = requireIosApp(uploadRequest.settings);
        // biome-ignore lint/performance/noAwaitInLoops: releases are intentionally sequential.
        const uploadedIos = await uploadIos({
          app: iosApp,
          dependencies,
          runner,
          signingHistory: {
            settings: uploadRequest.settings,
            existingSigning: signing,
          },
        });

        uploadReports.push(uploadedIos.uploadReport);
        signing = uploadedIos.signing;
        break;
      }
      case 'android': {
        const androidApp = requireAndroidApp(uploadRequest.settings);
        const uploadedAndroid = await uploadAndroid({
          app: androidApp,
          settings: uploadRequest.settings,
          dependencies,
          runner,
        });

        uploadReports.push(uploadedAndroid);
        break;
      }
      default:
        throw new Error('Unknown platform.');
    }
  }

  await saveLastUpload(uploadRequest.settings.projectPath, uploadReports, signing);

  return uploadReports;
}

async function requirePassingChecks(
  settings: LaunchSettings,
  dependencies: UploadDependencies,
): Promise<void> {
  const runChecks = dependencies.doctor ?? runDoctor;
  const checks = await runChecks(settings);
  const failedChecks = checks.filter(function hasCheckFailed(check) {
    return check.status == 'fail';
  });

  if (failedChecks.length > 0) {
    const failureLines = failedChecks
      .map(function describeFailedCheck(check) {
        return `- ${check.label}: ${check.detail}`;
      })
      .join('\n');

    throw new Error(`Preflight failed:\n${failureLines}`);
  }
}

interface UploadIosOptions {
  app: IosAppSettings;
  dependencies: UploadDependencies;
  runner: CommandRunner;
  signingHistory: SigningHistory;
}

async function uploadIos({
  app,
  dependencies,
  runner,
  signingHistory,
}: UploadIosOptions): Promise<UploadedIosBuild> {
  const client =
    dependencies.appleClient ?? (await createAppleClient(dependencies.appleCredentials));
  const appleApp = await client.findApp(app.bundleId);
  const secrets = dependencies.secrets ?? macosKeychainRunner;
  const signingToReuse = await pickSigningToReuse(signingHistory, secrets);
  const signing = await ensureSigning(
    client,
    { appName: app.name, bundleId: app.bundleId },
    { runner, secrets },
    signingToReuse,
  );
  const buildNumber = await findNextIosBuildNumber({
    client,
    appId: appleApp.id,
    iosApp: app,
    settings: signingHistory.settings,
  });
  const ipaPath = await compileIos(app, buildNumber, signing, runner);

  await uploadIpa(
    client,
    {
      appId: appleApp.id,
      bundleId: app.bundleId,
      version: app.version,
      buildNumber,
      ipaPath,
    },
    dependencies.upload,
  );

  const build = await waitForBuild(
    client,
    appleApp.id,
    app.version,
    buildNumber,
    dependencies.upload,
  );

  return {
    signing,
    uploadReport: {
      platform: 'ios',
      artifact: ipaPath,
      uploaded: true,
      submitted: false,
      details: [
        `Bundle ID ${app.bundleId} ready`,
        `Certificate ${signing.certificateName}`,
        `Profile ${signing.profileName}`,
        `Build ${String(buildNumber)} processed (${build.id}), in TestFlight`,
      ],
    },
  };
}

/** Reuses the signing saved in .launch when its identity is still in the keychain. */
async function pickSigningToReuse(
  signingHistory: SigningHistory,
  secrets: KeychainRunner,
): Promise<SigningAssets | undefined> {
  const existingSigning = signingHistory.existingSigning;
  const launchHistory = await loadLaunchHistory(signingHistory.settings.projectPath);
  const savedSigning = launchHistory.signing?.ios;

  if (savedSigning == null) {
    return existingSigning;
  }

  const hasSavedIdentity = await hasStoredIdentity(savedSigning.identityAccount, secrets);

  if (hasSavedIdentity) {
    return savedSigning;
  }

  return existingSigning;
}

interface UploadAndroidOptions {
  app: AndroidAppSettings;
  settings: LaunchSettings;
  dependencies: UploadDependencies;
  runner: CommandRunner;
}

async function uploadAndroid({
  app,
  settings,
  dependencies,
  runner,
}: UploadAndroidOptions): Promise<UploadReport> {
  const loadServiceAccountKey = dependencies.loadServiceAccountKey ?? loadGoogleCredentials;
  const serviceAccountKey = await loadServiceAccountKey(app.packageName);
  const createPlayEditClient = dependencies.createPlayEditClient ?? createPlayClient;
  const play = createPlayEditClient(serviceAccountKey);
  const nextVersionCode = await findNextPlayVersionCode(play, app, settings);
  const foundKeystore = await loadUploadKeystore(
    app.packageName,
    dependencies.secrets ?? macosKeychainRunner,
  );
  const aabPath = await compileAndroid(
    app,
    nextVersionCode,
    runner,
    foundKeystore?.uploadKeystore ?? null,
  );
  const mappingPath = await findAndroidMappingFile(app);
  const versionCode = await releaseToPlay(play, {
    app,
    aabPath,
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

  return {
    platform: 'android',
    artifact: aabPath,
    uploaded: true,
    submitted: false,
    details,
  };
}
