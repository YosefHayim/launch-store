import type { AppleRequestClient } from '#src/apple/connection/client';
import type { AppleCredentials } from '#src/apple/connection/token';
import type { IpaUploadDependencies } from '#src/apple/builds/upload';
import type { ChangeConfirmation } from '#src/confirm-change';
import type { CommandRunner } from '#src/command-runner';
import { runDoctor, type DoctorCheck } from '#src/preflight/doctor';
import { listFoldersToCreate } from '#src/release/expo-prebuild';
import type { PlayEditClient } from '#src/google-play/client';
import { PLAY_INTERNAL_TRACK } from '#src/google-play/tracks';
import type { KeychainRunner } from '#src/keychain';
import { requireAndroidApp, requireIosApp } from '#src/settings/launch-settings';
import type { AndroidAppSettings } from '#src/settings/android-app';
import type { IosAppSettings } from '#src/settings/ios-app';
import type { LaunchSettings, Platform } from '#src/settings/launch-settings';
import { getLiveStatus, type LiveStatus } from '#src/release/live-status';
import { listNextBuildNumbers, type NextBuildNumbers } from '#src/release/build-numbers';
import type { ManualBlocker } from '#src/manual-blocker';
import { listManualBlockers } from '#src/preflight/manual-blockers';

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
  appleClient?: AppleRequestClient;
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

interface UploadPlanStep {
  platform: Platform;
  step: string;
  detail: string;
}

interface UploadPlan {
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

/** Keeps only the chosen platforms, so preflight never checks an app the user did not pick. */
export function selectPlatformSettings(
  settings: LaunchSettings,
  platforms: readonly Platform[],
): LaunchSettings {
  const { ios: _iosApp, android: _androidApp, ...sharedSettings } = settings;
  const selectedSettings: LaunchSettings = sharedSettings;

  if (platforms.includes('ios')) {
    selectedSettings.ios = requireIosApp(settings);
  }

  if (platforms.includes('android')) {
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
