// The two build paths. No provider layer: xcodebuild or Gradle, then the artifact path.
// Each build first stamps the version and the build number into the native project.

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { DIGITS, removeLeadingCharacters } from '#src/character-checks';
import type { AndroidAppSettings } from '#src/settings/android-app';
import type { CommandRunner } from '#src/command-runner';
import type { UploadKeystore } from '#src/saved-upload-keystore';
import { isPresent, requireBuiltFile } from '#src/release/file-presence';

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

  return requireBuiltFile(bundleFolder, '.aab');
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
  const scriptLines = gradleScript.split('\n');
  const codeLinePosition = scriptLines.findIndex(function hasVersionCode(scriptLine) {
    return stampVersionCode(scriptLine, versionCode) != null;
  });
  const nameLinePosition = scriptLines.findIndex(function hasVersionName(scriptLine) {
    return stampVersionName(scriptLine, version) != null;
  });
  const stampedCodeLine = stampVersionCode(scriptLines[codeLinePosition] ?? '', versionCode);
  const stampedNameLine = stampVersionName(scriptLines[nameLinePosition] ?? '', version);

  if (stampedCodeLine == null || stampedNameLine == null) {
    return null;
  }

  scriptLines[codeLinePosition] = stampedCodeLine;
  scriptLines[nameLinePosition] = stampedNameLine;

  return scriptLines.join('\n');
}

/** The line with the new number, or null when it does not set a written versionCode. */
function stampVersionCode(scriptLine: string, versionCode: number): string | null {
  const setting = splitGradleSetting(scriptLine, 'versionCode');

  if (setting == null) {
    return null;
  }

  const textAfterNumber = removeLeadingCharacters(setting.writtenValue, DIGITS);

  if (textAfterNumber == setting.writtenValue) {
    return null;
  }

  return `${setting.textBefore}${String(versionCode)}${textAfterNumber}`;
}

/** The line with the new version, or null when it does not set a versionName in quotes. */
function stampVersionName(scriptLine: string, version: string): string | null {
  const setting = splitGradleSetting(scriptLine, 'versionName');

  if (setting == null) {
    return null;
  }

  // Both kinds of quotes are fine, so '1.0.0' and "1.0.0" split into the same three parts.
  const [textBeforeQuote, oldVersion, ...partsAfterVersion] = setting.writtenValue
    .replaceAll("'", '"')
    .split('"');

  if (textBeforeQuote != '' || oldVersion == null || partsAfterVersion.length == 0) {
    return null;
  }

  const textAfterVersion = setting.writtenValue.slice(oldVersion.length + 2);

  return `${setting.textBefore}${JSON.stringify(version)}${textAfterVersion}`;
}

interface GradleSetting {
  /** The indentation, the name and the = sign, exactly as written. */
  textBefore: string;
  /** The value and everything after it, such as a comment. */
  writtenValue: string;
}

/** Splits `versionCode 12` (Groovy) and `versionCode = 12` (Kotlin) before the value. */
function splitGradleSetting(scriptLine: string, settingName: string): GradleSetting | null {
  const lineWithoutIndent = scriptLine.trimStart();

  if (!lineWithoutIndent.startsWith(settingName)) {
    return null;
  }

  let writtenValue = lineWithoutIndent.slice(settingName.length).trimStart();

  if (writtenValue.startsWith('=')) {
    writtenValue = writtenValue.slice(1).trimStart();
  }

  const textBefore = scriptLine.slice(0, scriptLine.length - writtenValue.length);

  return { textBefore, writtenValue };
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
