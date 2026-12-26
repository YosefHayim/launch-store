// The two build paths. No provider layer: xcodebuild or Gradle, then the artifact path.
// Each build first stamps the version and the build number into the native project.

import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { AndroidAppSettings } from '#src/settings/android-app';
import type { CommandRunner } from '#src/command-runner';
import type { UploadKeystore } from '#src/saved-upload-keystore';
import { isPresent } from '#src/release/file-presence';

interface CompileAndroidOptions {
  app: AndroidAppSettings;
  versionCode: number;
  runner: CommandRunner;
  uploadKeystore?: UploadKeystore | null | undefined;
}

/**
 * Stamps versionCode and versionName into the app's Gradle file, then runs Gradle's release
 * bundle. With an upload keystore, Gradle signs with it through the injected signing
 * properties instead of the project's own signing setup.
 * @see https://developer.android.com/studio/publish/versioning
 * @see https://docs.fastlane.tools/actions/gradle/
 */
export async function compileAndroid({
  app,
  versionCode,
  runner,
  uploadKeystore = null,
}: CompileAndroidOptions): Promise<string> {
  const androidDirectory = join(app.projectPath, 'android');

  await stampGradleVersion(join(androidDirectory, 'app'), app.version, versionCode);

  if (uploadKeystore != null) {
    await runSignedGradleBundle(androidDirectory, uploadKeystore, runner);
  } else {
    await runner.run('./gradlew', ['bundleRelease'], { cwd: androidDirectory });
  }

  const bundleFolder = join(androidDirectory, 'app', 'build', 'outputs', 'bundle', 'release');
  const files = await readdir(bundleFolder);
  const aab = files.find(function nameEndsWithAab(name) {
    return name.endsWith('.aab');
  });

  if (aab == null) {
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

/** Replaces versionCode and versionName in build.gradle or build.gradle.kts. */
async function stampGradleVersion(
  appDirectory: string,
  version: string,
  versionCode: number,
): Promise<void> {
  const gradlePath = await findGradleFile(appDirectory);
  const gradleScript = await readFile(gradlePath, 'utf8');
  const stampedScript = replaceVersionLines(gradleScript, version, versionCode);

  if (stampedScript == null) {
    throw new Error(
      `${gradlePath} needs written versionCode and versionName lines for launch to stamp.`,
    );
  }

  await writeFile(gradlePath, stampedScript);
}

/** The Gradle script with the new version in it, or null when either version line is missing. */
function replaceVersionLines(
  gradleScript: string,
  version: string,
  versionCode: number,
): string | null {
  // versionCode 12 (Groovy) or versionCode = 12 (Kotlin), at the start of a line.
  const versionCodeLine = /^(\s*versionCode\s*=?\s*)\d+/m;
  // versionName "1.0.0" (Groovy) or versionName = "1.0.0" (Kotlin), at the start of a line.
  const versionNameLine = /^(\s*versionName\s*=?\s*)["'][^"'\n]*["']/m;
  const hasVersionLines = versionCodeLine.test(gradleScript) && versionNameLine.test(gradleScript);

  if (!hasVersionLines) {
    return null;
  }

  return gradleScript
    .replace(versionCodeLine, function stampVersionCode(_line, prefix: string) {
      return `${prefix}${String(versionCode)}`;
    })
    .replace(versionNameLine, function stampVersionName(_line, prefix: string) {
      return `${prefix}${JSON.stringify(version)}`;
    });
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
