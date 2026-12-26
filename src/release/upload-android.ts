import { compileAndroid, findAndroidMappingFile } from '#src/release/compile-android';
import type { CommandRunner } from '#src/command-runner';
import { createPlayClient } from '#src/google-play/client';
import { PLAY_INTERNAL_TRACK } from '#src/google-play/tracks';
import { releaseToPlay } from '#src/google-play/releases';
import { loadGoogleCredentials } from '#src/store-credentials';
import { loadUploadKeystore } from '#src/saved-upload-keystore';
import { macosKeychainRunner } from '#src/keychain';
import type { AndroidAppSettings } from '#src/settings/android-app';
import type { LaunchSettings } from '#src/settings/launch-settings';
import { findNextPlayVersionCode } from '#src/release/build-numbers';
import type { UploadDependencies, UploadReport } from '#src/release/upload-plan';

interface UploadAndroidOptions {
  app: AndroidAppSettings;
  settings: LaunchSettings;
  dependencies: UploadDependencies;
  runner: CommandRunner;
}

export async function uploadAndroid({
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
  const aabPath = await compileAndroid({
    app,
    versionCode: nextVersionCode,
    runner,
    uploadKeystore: foundKeystore?.uploadKeystore ?? null,
  });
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
