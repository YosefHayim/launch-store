import { findApp } from '#src/apple/apps';
import { createAppleClient } from '#src/apple/client';
import { ensureSigning, hasStoredIdentity } from '#src/apple/signing';
import type { SigningAssets } from '#src/apple/signing';
import { uploadIpa, waitForBuild } from '#src/apple/upload';
import { compileIos } from '#src/release/compile-ios';
import type { CommandRunner } from '#src/command-runner';
import { macosKeychainRunner, type KeychainRunner } from '#src/keychain';
import { loadLaunchHistory } from '#src/release/launch-history';
import type { IosAppSettings } from '#src/settings/ios-app';
import type { LaunchSettings } from '#src/settings/launch-settings';
import { findNextIosBuildNumber } from '#src/release/build-numbers';
import type { UploadReport, UploadDependencies } from '#src/release/upload-plan';

/** The settings, which say where .launch keeps the saved signing, and the signing this run already made. */
interface SigningHistory {
  settings: LaunchSettings;
  existingSigning: SigningAssets | undefined;
}

interface UploadedIosBuild {
  uploadReport: UploadReport;
  signing: SigningAssets;
}

interface UploadIosOptions {
  app: IosAppSettings;
  dependencies: UploadDependencies;
  runner: CommandRunner;
  signingHistory: SigningHistory;
}

export async function uploadIos({
  app,
  dependencies,
  runner,
  signingHistory,
}: UploadIosOptions): Promise<UploadedIosBuild> {
  const client =
    dependencies.appleClient ?? (await createAppleClient(dependencies.appleCredentials));
  const appleApp = await findApp(client, app.bundleId);
  const secrets = dependencies.secrets ?? macosKeychainRunner;
  const signingToReuse = await pickSigningToReuse(signingHistory, secrets);
  const signing = await ensureSigning({
    client,
    signingTarget: { appName: app.name, bundleId: app.bundleId },
    dependencies: { runner, secrets },
    existing: signingToReuse,
  });
  const buildNumber = await findNextIosBuildNumber({
    client,
    appId: appleApp.id,
    iosApp: app,
    settings: signingHistory.settings,
  });
  const ipaPath = await compileIos({ app, buildNumber, signing, runner });

  const buildUploadId = await uploadIpa(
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

  const build = await waitForBuild({
    client,
    appId: appleApp.id,
    version: app.version,
    buildNumber,
    buildUploadId,
    dependencies: dependencies.upload,
  });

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
