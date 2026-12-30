import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { IosAppSettings } from '#src/settings/ios-app';
import type { CommandRunner } from '#src/command-runner';
import type { SigningAssets } from '#src/apple/signing/signing-assets';
import { isPresent, requireBuiltFile } from '#src/release/file-presence';

interface NativeProject {
  flag: '-workspace' | '-project';
  name: string;
}

interface CompileIosOptions {
  app: IosAppSettings;
  buildNumber: number;
  signing: SigningAssets;
  runner: CommandRunner;
}

/**
 * Archives and exports the IPA with this build number. MARKETING_VERSION and
 * CURRENT_PROJECT_VERSION fill an Info.plist that refers to them; an Info.plist with written
 * values, as Expo prebuild makes, is stamped first.
 * @see https://developer.apple.com/documentation/xcode/build-settings-reference#Marketing-Version
 * @see https://developer.apple.com/documentation/xcode/build-settings-reference#Current-Project-Version
 */
export async function compileIos({
  app,
  buildNumber,
  signing,
  runner,
}: CompileIosOptions): Promise<string> {
  const iosDirectory = join(app.projectPath, 'ios');
  const nativeProject = await findIosProject(iosDirectory);
  const ipaFolder = join(app.projectPath, 'build', 'ios');
  const archivePath = join(app.projectPath, 'build', `${app.scheme}.xcarchive`);

  await stampIosInfoPlist({
    plistPath: join(iosDirectory, app.scheme, 'Info.plist'),
    version: app.version,
    buildNumber,
    runner,
  });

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

  // Xcode names the .ipa after the app, so a renamed app would leave its old .ipa behind.
  await rm(ipaFolder, { recursive: true, force: true });
  await mkdir(ipaFolder, { recursive: true });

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

  return requireBuiltFile(ipaFolder, '.ipa');
}

interface StampIosInfoPlistOptions {
  plistPath: string;
  version: string;
  buildNumber: number;
  runner: CommandRunner;
}

/** Writes the version and the build number unless the key refers to a build setting. */
async function stampIosInfoPlist({
  plistPath,
  version,
  buildNumber,
  runner,
}: StampIosInfoPlistOptions): Promise<void> {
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
  const archivedAppPath = await requireBuiltFile(applicationsFolder, '.app');
  const plistPath = join(archivedAppPath, 'Info.plist');
  const archived = await runner.run('plutil', [
    '-extract',
    'CFBundleVersion',
    'raw',
    '-o',
    '-',
    plistPath,
  ]);
  const archivedBuildNumber = archived.stdout.trim();

  if (archivedBuildNumber != String(buildNumber)) {
    throw new Error(
      `The archive has build number ${archivedBuildNumber}, not ${String(buildNumber)}. Set CFBundleVersion to $(CURRENT_PROJECT_VERSION) in the app's Info.plist.`,
    );
  }
}

async function findIosProject(directory: string): Promise<NativeProject> {
  const entries = await readdir(directory, { withFileTypes: true });
  const workspace = entries.find(function directoryEndsWithWorkspace(folder) {
    return folder.isDirectory() && folder.name.endsWith('.xcworkspace');
  });

  if (workspace != null) {
    return { flag: '-workspace', name: workspace.name };
  }

  const project = entries.find(function directoryEndsWithProject(folder) {
    return folder.isDirectory() && folder.name.endsWith('.xcodeproj');
  });

  if (project != null) {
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
