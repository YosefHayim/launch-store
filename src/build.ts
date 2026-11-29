// The two build paths. No provider layer: xcodebuild or Gradle, then the artifact path.

import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { AndroidConfig, CommandRunner, IosConfig, SigningAssets } from './types.ts';

interface NativeProject {
  flag: '-workspace' | '-project';
  name: string;
}

export async function compileIos(
  app: IosConfig,
  signing: SigningAssets,
  runner: CommandRunner,
): Promise<string> {
  const iosDirectory = join(app.projectPath, 'ios');
  const nativeProject = await findIosProject(iosDirectory);
  const outputDirectory = join(app.projectPath, 'build', 'ios');
  const archivePath = join(app.projectPath, 'build', `${app.scheme}.xcarchive`);
  await mkdir(outputDirectory, { recursive: true });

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

  const exportOptionsPath = join(outputDirectory, 'ExportOptions.plist');
  await writeFile(
    exportOptionsPath,
    exportOptionsPlist(app.bundleId, signing.profileName, signing.teamId),
  );
  await runner.run(
    'xcodebuild',
    [
      '-exportArchive',
      '-archivePath',
      archivePath,
      '-exportOptionsPlist',
      exportOptionsPath,
      '-exportPath',
      outputDirectory,
      ...signingArguments,
    ],
    { cwd: iosDirectory },
  );

  const files = await readdir(outputDirectory);
  const ipa = files.find(function isIpa(name) {
    return name.endsWith('.ipa');
  });

  if (ipa == null) {
    throw new Error(`xcodebuild finished but no .ipa was found in ${outputDirectory}.`);
  }

  return join(outputDirectory, ipa);
}

export async function compileAndroid(app: AndroidConfig, runner: CommandRunner): Promise<string> {
  const androidDirectory = join(app.projectPath, 'android');
  await runner.run('./gradlew', ['bundleRelease'], { cwd: androidDirectory });
  const outputDirectory = join(androidDirectory, 'app', 'build', 'outputs', 'bundle', 'release');
  const files = await readdir(outputDirectory);
  const aab = files.find(function isAab(name) {
    return name.endsWith('.aab');
  });

  if (aab == null) {
    throw new Error(`Gradle finished but no .aab was found in ${outputDirectory}.`);
  }

  return join(outputDirectory, aab);
}

async function findIosProject(directory: string): Promise<NativeProject> {
  const entries = await readdir(directory, { withFileTypes: true });
  const workspace = entries.find(function isWorkspace(entry) {
    return entry.isDirectory() && entry.name.endsWith('.xcworkspace');
  });

  if (workspace != null) {
    return { flag: '-workspace', name: workspace.name };
  }

  const project = entries.find(function isProject(entry) {
    return entry.isDirectory() && entry.name.endsWith('.xcodeproj');
  });

  if (project != null) {
    return { flag: '-project', name: project.name };
  }

  throw new Error(`No .xcworkspace or .xcodeproj was found in ${directory}.`);
}

function exportOptionsPlist(bundleId: string, profileName: string, teamId: string): string {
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

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}
