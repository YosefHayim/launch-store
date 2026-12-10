// The two build paths. No provider layer: xcodebuild or Gradle, then the artifact path.
// Each build first stamps the version and the build number into the native project.

import { access, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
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

/**
 * Archives and exports the IPA with this build number. MARKETING_VERSION and
 * CURRENT_PROJECT_VERSION fill an Info.plist that refers to them; an Info.plist with written
 * values, as Expo prebuild makes, is stamped first.
 * @see https://developer.apple.com/documentation/xcode/build-settings-reference#Marketing-Version
 * @see https://developer.apple.com/documentation/xcode/build-settings-reference#Current-Project-Version
 */
export async function compileIos(
  app: IosAppSettings,
  buildNumber: number,
  signing: SigningAssets,
  runner: CommandRunner,
): Promise<string> {
  const iosDirectory = join(app.projectPath, 'ios');
  const nativeProject = await findIosProject(iosDirectory);
  const ipaFolder = join(app.projectPath, 'build', 'ios');
  const archivePath = join(app.projectPath, 'build', `${app.scheme}.xcarchive`);

  await mkdir(ipaFolder, { recursive: true });
  await stampIosInfoPlist(
    join(iosDirectory, app.scheme, 'Info.plist'),
    app.version,
    buildNumber,
    runner,
  );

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
      `MARKETING_VERSION=${app.version}`,
      `CURRENT_PROJECT_VERSION=${String(buildNumber)}`,
      'archive',
    ],
    { cwd: iosDirectory },
  );
  await requireArchivedBuildNumber(archivePath, buildNumber, runner);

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
 * Stamps versionCode and versionName into the app's Gradle file, then runs Gradle's release
 * bundle. With an upload keystore, Gradle signs with it through the injected signing
 * properties instead of the project's own signing setup.
 * @see https://developer.android.com/studio/publish/versioning
 * @see https://docs.fastlane.tools/actions/gradle/
 */
export async function compileAndroid(
  app: AndroidAppSettings,
  versionCode: number,
  runner: CommandRunner,
  uploadKeystore: UploadKeystore | null = null,
): Promise<string> {
  const androidDirectory = join(app.projectPath, 'android');

  await stampGradleVersion(join(androidDirectory, 'app'), app.version, versionCode);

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
    // Some /bin/sh implementations discard Gradle's dotted environment variables.
    await runner.run(
      'bash',
      [
        './gradlew',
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

  const hasMappingFile = await isPresent(mappingPath);

  if (!hasMappingFile) {
    return null;
  }

  return mappingPath;
}

/** Writes the version and the build number unless the key refers to a build setting. */
async function stampIosInfoPlist(
  plistPath: string,
  version: string,
  buildNumber: number,
  runner: CommandRunner,
): Promise<void> {
  const hasInfoPlist = await isPresent(plistPath);

  if (!hasInfoPlist) {
    return;
  }

  const stampedKeys = [
    { key: 'CFBundleShortVersionString', stamp: version },
    { key: 'CFBundleVersion', stamp: String(buildNumber) },
  ];

  for (const stampedKey of stampedKeys) {
    // biome-ignore lint/performance/noAwaitInLoops: plutil edits one file, one key at a time.
    const written = await runner.run('plutil', [
      '-extract',
      stampedKey.key,
      'raw',
      '-o',
      '-',
      plistPath,
    ]);
    const isBuildSettingReference = written.stdout.trim().startsWith('$(');

    if (isBuildSettingReference) {
      continue;
    }

    await runner.run('plutil', [
      '-replace',
      stampedKey.key,
      '-string',
      stampedKey.stamp,
      plistPath,
    ]);
  }
}

/** Fails before the upload when the archived app has another build number than the one asked. */
async function requireArchivedBuildNumber(
  archivePath: string,
  buildNumber: number,
  runner: CommandRunner,
): Promise<void> {
  const applicationsFolder = join(archivePath, 'Products', 'Applications');
  const archivedNames = await readdir(applicationsFolder);
  const appName = archivedNames.find(function nameEndsWithApp(name) {
    return name.endsWith('.app');
  });
  const hasNoApp = appName == null;

  if (hasNoApp) {
    throw new Error(`xcodebuild finished but no .app was found in ${applicationsFolder}.`);
  }

  const plistPath = join(applicationsFolder, appName, 'Info.plist');
  const archived = await runner.run('plutil', [
    '-extract',
    'CFBundleVersion',
    'raw',
    '-o',
    '-',
    plistPath,
  ]);
  const archivedBuildNumber = archived.stdout.trim();
  const isExpectedBuildNumber = archivedBuildNumber == String(buildNumber);

  if (!isExpectedBuildNumber) {
    throw new Error(
      `The archive has build number ${archivedBuildNumber}, not ${String(buildNumber)}. Set CFBundleVersion to $(CURRENT_PROJECT_VERSION) in the app's Info.plist.`,
    );
  }
}

/** Replaces versionCode and versionName in build.gradle or build.gradle.kts. */
async function stampGradleVersion(
  appDirectory: string,
  version: string,
  versionCode: number,
): Promise<void> {
  const gradlePath = await findGradleFile(appDirectory);
  const gradleScript = await readFile(gradlePath, 'utf8');
  // versionCode 12 (Groovy) or versionCode = 12 (Kotlin), at the start of a line.
  const versionCodeLine = /^(\s*versionCode\s*=?\s*)\d+/m;
  // versionName "1.0.0" (Groovy) or versionName = "1.0.0" (Kotlin), at the start of a line.
  const versionNameLine = /^(\s*versionName\s*=?\s*)["'][^"'\n]*["']/m;
  const hasVersionLines = versionCodeLine.test(gradleScript) && versionNameLine.test(gradleScript);

  if (!hasVersionLines) {
    throw new Error(
      `${gradlePath} needs written versionCode and versionName lines for launch to stamp.`,
    );
  }

  const stampedScript = gradleScript
    .replace(versionCodeLine, function stampVersionCode(_line, prefix: string) {
      return `${prefix}${String(versionCode)}`;
    })
    .replace(versionNameLine, function stampVersionName(_line, prefix: string) {
      return `${prefix}${JSON.stringify(version)}`;
    });

  await writeFile(gradlePath, stampedScript);
}

async function findGradleFile(appDirectory: string): Promise<string> {
  const groovyPath = join(appDirectory, 'build.gradle');
  const hasGroovyFile = await isPresent(groovyPath);

  if (hasGroovyFile) {
    return groovyPath;
  }

  const kotlinPath = join(appDirectory, 'build.gradle.kts');
  const hasKotlinFile = await isPresent(kotlinPath);

  if (hasKotlinFile) {
    return kotlinPath;
  }

  throw new Error(`No build.gradle or build.gradle.kts was found in ${appDirectory}.`);
}

async function isPresent(path: string): Promise<boolean> {
  try {
    await access(path);
  } catch (error) {
    const isMissingFile = error instanceof Error && 'code' in error && error.code == 'ENOENT';

    if (isMissingFile) {
      return false;
    }

    throw error;
  }

  return true;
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
