import { findApp } from '#src/apple/apps';
import { createAppleClient } from '#src/apple/client';
import { ensureSigning, hasStoredIdentity } from '#src/apple/signing';
import type { SigningAssets } from '#src/apple/signing';
import { uploadIpa, waitForBuild } from '#src/apple/upload';
import { compileIos } from '#src/release/compile-ios';
import type { CommandRunner } from '#src/command-runner';
import { macosKeychainRunner, type KeychainRunner } from '#src/keychain';
import { loadLaunchHistory, rememberIosSigning } from '#src/release/launch-history';
import type { IosAppSettings } from '#src/settings/ios-app';
import type { LaunchSettings } from '#src/settings/launch-settings';
import { findNextIosBuildNumber } from '#src/release/build-numbers';
import type { UploadReport, UploadDependencies } from '#src/release/upload-plan';

interface UploadIosOptions {
  app: IosAppSettings;
  settings: LaunchSettings;
  dependencies: UploadDependencies;
  runner: CommandRunner;
}

export async function uploadIos({
  app,
  settings,
  dependencies,
  runner,
}: UploadIosOptions): Promise<UploadReport> {
  const client =
    dependencies.appleClient ?? (await createAppleClient(dependencies.appleCredentials));
  const appleApp = await findApp(client, app.bundleId);
  const secrets = dependencies.secrets ?? macosKeychainRunner;
  const signingToReuse = await findSigningToReuse(settings.projectPath, secrets);
  const signing = await ensureSigning({
    client,
    signingTarget: { appName: app.name, bundleId: app.bundleId },
    dependencies: { runner, secrets },
    existing: signingToReuse,
  });

  await rememberIosSigning(settings.projectPath, signing);

  const buildNumber = await findNextIosBuildNumber({
    client,
    appId: appleApp.id,
    iosApp: app,
    settings,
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
  };
}

/** The signing saved in .launch, when its identity is still in the keychain. */
async function findSigningToReuse(
  projectPath: string,
  secrets: KeychainRunner,
): Promise<SigningAssets | undefined> {
  const launchHistory = await loadLaunchHistory(projectPath);
  const savedSigning = launchHistory.signing?.ios;

  if (savedSigning == null) {
    return undefined;
  }

  const hasSavedIdentity = await hasStoredIdentity(savedSigning.identityAccount, secrets);

  if (!hasSavedIdentity) {
    return undefined;
  }

  return savedSigning;
}
