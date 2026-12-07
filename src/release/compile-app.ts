// The two build paths. No provider layer: xcodebuild or Gradle, then the artifact path.

import { access, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { AndroidAppSettings, IosAppSettings } from '#src/settings/launch-settings';
import type { CommandRunner } from '#src/command-runner';
import type { SigningAssets } from '#src/apple/signing';
import type { UploadKeystore } from '#src/keychain';

interface NativeProject {
  flag: '-workspace' | '-project';
  name: string;
}

export async function compileIos(
  app: IosAppSettings,
  signing: SigningAssets,
  runner: CommandRunner,
): Promise<string> {
  const iosDirectory = join(app.projectPath, 'ios');
  const nativeProject = await findIosProject(iosDirectory);
  const ipaFolder = join(app.projectPath, 'build', 'ios');
  const archivePath = join(app.projectPath, 'build', `${app.scheme}.xcarchive`);

  await mkdir(ipaFolder, { recursive: true });

  const signingArguments = [
    'CODE_SIGN_STYLE=Manual',
    'CODE_SIGN_IDENTITY=Apple Distribution',
    `PROVISIONING_PROFILE_SPECIFIER=${signing.profileName}`,
    `PRODUCT_BUNDLE_IDENTIFIER=${app.bundleId}`,
  ];

  await runner.run(
    'xcodebuild',
    [
      nativeProject.flag,
      nativeProject.name,
      '-scheme',
      app.scheme,
      '-configuration',
      'Release',
      '-destination',
      'generic/platform=iOS',
      '-archivePath',
      archivePath,
      ...signingArguments,
      'archive',
    ],
    { cwd: iosDirectory },
  );

  const exportPlistPath = join(ipaFolder, 'ExportOptions.plist');

  await writeFile(
    exportPlistPath,
    createExportPlist(app.bundleId, signing.profileName, signing.teamId),
  );

  await runner.run(
    'xcodebuild',
    [
      '-exportArchive',
      '-archivePath',
      archivePath,
      '-exportOptionsPlist',
      exportPlistPath,
      '-exportPath',
      ipaFolder,
      ...signingArguments,
    ],
    { cwd: iosDirectory },
  );

  const files = await readdir(ipaFolder);
  const ipa = files.find(function nameEndsWithIpa(name) {
    return name.endsWith('.ipa');
  });
  const ipaMissing = ipa == null;

  if (ipaMissing) {
    throw new Error(`xcodebuild finished but no .ipa was found in ${ipaFolder}.`);
  }

  return join(ipaFolder, ipa);
}

/**
 * Runs Gradle's release bundle. With an upload keystore, Gradle signs with it through the
 * injected signing properties instead of the project's own signing setup.
 * @see https://docs.fastlane.tools/actions/gradle/
 */
export async function compileAndroid(
  app: AndroidAppSettings,
  runner: CommandRunner,
  uploadKeystore: UploadKeystore | null = null,
): Promise<string> {
  const androidDirectory = join(app.projectPath, 'android');
  const hasUploadKeystore = uploadKeystore != null;

  if (hasUploadKeystore) {
    await runSignedGradleBundle(androidDirectory, uploadKeystore, runner);
  } else {
    await runner.run('./gradlew', ['bundleRelease'], { cwd: androidDirectory });
  }

  const bundleFolder = join(androidDirectory, 'app', 'build', 'outputs', 'bundle', 'release');
  const files = await readdir(bundleFolder);
  const aab = files.find(function nameEndsWithAab(name) {
    return name.endsWith('.aab');
  });
  const aabMissing = aab == null;

  if (aabMissing) {
    throw new Error(`Gradle finished but no .aab was found in ${bundleFolder}.`);
  }

  return join(bundleFolder, aab);
}

/**
 * Passes the passwords as ORG_GRADLE_PROJECT_ environment variables so they stay out of the
 * process list; Gradle reads them as the same project properties as -P.
 * @see https://docs.gradle.org/current/userguide/build_environment.html
 */
async function runSignedGradleBundle(
  androidDirectory: string,
  uploadKeystore: UploadKeystore,
  runner: CommandRunner,
): Promise<void> {
  const keystoreFolder = await mkdtemp(join(tmpdir(), 'launch-keystore-'));
  const keystorePath = join(keystoreFolder, 'upload.jks');

  try {
    await writeFile(keystorePath, Buffer.from(uploadKeystore.keystore, 'base64'), { mode: 0o600 });
    await runner.run(
      './gradlew',
      [
        'bundleRelease',
        `-Pandroid.injected.signing.store.file=${keystorePath}`,
        `-Pandroid.injected.signing.key.alias=${uploadKeystore.keyAlias}`,
      ],
      {
        cwd: androidDirectory,
        environment: {
          'ORG_GRADLE_PROJECT_android.injected.signing.store.password':
            uploadKeystore.storePassword,
          'ORG_GRADLE_PROJECT_android.injected.signing.key.password': uploadKeystore.keyPassword,
        },
      },
    );
  } finally {
    await rm(keystoreFolder, { recursive: true, force: true });
  }
}

/**
 * The R8 mapping file Gradle writes beside the bundle when the release build is minified,
 * or null when it is not (React Native leaves minifying off by default).
 *
 * @see https://developer.android.com/build/shrink-code#decode-stack-trace
 */
export async function findAndroidMappingFile(app: AndroidAppSettings): Promise<string | null> {
  const mappingPath = join(
    app.projectPath,
    'android',
    'app',
    'build',
    'outputs',
    'mapping',
    'release',
    'mapping.txt',
  );

  try {
    await access(mappingPath);
  } catch (error) {
    const isMissingMappingFile =
      error instanceof Error && 'code' in error && error.code == 'ENOENT';

    if (isMissingMappingFile) {
      return null;
    }

    throw error;
  }

  return mappingPath;
}

async function findIosProject(directory: string): Promise<NativeProject> {
  const entries = await readdir(directory, { withFileTypes: true });
  const workspace = entries.find(function directoryEndsWithWorkspace(folder) {
    return folder.isDirectory() && folder.name.endsWith('.xcworkspace');
  });
  const workspaceFound = workspace != null;

  if (workspaceFound) {
    return { flag: '-workspace', name: workspace.name };
  }

  const project = entries.find(function directoryEndsWithProject(folder) {
    return folder.isDirectory() && folder.name.endsWith('.xcodeproj');
  });
  const projectFound = project != null;

  if (projectFound) {
    return { flag: '-project', name: project.name };
  }

  throw new Error(`No .xcworkspace or .xcodeproj was found in ${directory}.`);
}

function createExportPlist(bundleId: string, profileName: string, teamId: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>method</key>
  <string>app-store</string>
  <key>signingStyle</key>
  <string>manual</string>
  <key>teamID</key>
  <string>${escapeXml(teamId)}</string>
  <key>provisioningProfiles</key>
  <dict>
    <key>${escapeXml(bundleId)}</key>
    <string>${escapeXml(profileName)}</string>
  </dict>
</dict>
</plist>
`;
}

function escapeXml(plainString: string): string {
  return plainString
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}
