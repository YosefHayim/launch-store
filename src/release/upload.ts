// launch upload: build, sign, and upload. iOS stops once the build is processed and in
// TestFlight; Android stops on the Play internal track. launch submit sends it on.

import type { SigningAssets } from '#src/apple/signing';
import { childProcessRunner } from '#src/command-runner';
import { confirmChange } from '#src/confirm-change';
import { runDoctor } from '#src/preflight/doctor';
import { createMissingNativeFolders } from '#src/release/expo-prebuild';
import { saveLastUpload } from '#src/release/launch-history';
import { requireAndroidApp, requireIosApp } from '#src/settings/launch-settings';
import type { LaunchSettings } from '#src/settings/launch-settings';
import {
  type UploadRequest,
  type UploadReport,
  selectPlatformSettings,
  type UploadDependencies,
} from '#src/release/upload-plan';
import { uploadIos } from '#src/release/upload-ios';
import { uploadAndroid } from '#src/release/upload-android';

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
