// Creates a missing ios/ or android/ folder with the project's own Expo prebuild.
// Prebuild: https://docs.expo.dev/workflow/prebuild/

import { readFile, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import type { CommandRunner } from '#src/command-runner';
import { confirmChange, type ChangeApproval } from '#src/confirm-change';
import type { LaunchSettings, Platform } from '#src/settings/launch-settings';
import { parseDocument, pickErrorMessage, pickFields, requireFields } from '#src/unknown-fields';

export type NativeFolderStatus = 'present' | 'missing' | 'not-a-folder';

export type ExpoPrebuildSupport = 'ready' | 'not-expo' | 'expo-not-installed';

export interface NativeFolder {
  platform: Platform;
  /** Absolute path of the app, where package.json and node_modules live. */
  appProjectPath: string;
  /** Absolute path of ios/ or android/ inside the app. */
  folderPath: string;
  folderStatus: NativeFolderStatus;
  /** Only known when the folder is missing; null otherwise. */
  prebuildSupport: ExpoPrebuildSupport | null;
}

/** The release's approval (--yes or the prompt) and the runner that starts Expo. */
export interface PrebuildApproval extends ChangeApproval {
  runner: CommandRunner;
}

// Prebuild downloads a template and installs packages (and CocoaPods on iOS), so it can be slow.
const PREBUILD_TIME_LIMIT_MS = 30 * 60 * 1000;
const ERROR_TAIL_LINE_LIMIT = 40;
const ERROR_TAIL_CHARACTER_LIMIT = 4096;

export async function findNativeFolder(
  appProjectPath: string,
  platform: Platform,
): Promise<NativeFolder> {
  const absoluteAppProjectPath = resolve(appProjectPath);
  const folderPath = join(absoluteAppProjectPath, platform);
  const folderStatus = await findNativeFolderStatus(folderPath);
  const isFolderMissing = folderStatus == 'missing';

  if (!isFolderMissing) {
    return {
      platform,
      appProjectPath: absoluteAppProjectPath,
      folderPath,
      folderStatus,
      prebuildSupport: null,
    };
  }

  return {
    platform,
    appProjectPath: absoluteAppProjectPath,
    folderPath,
    folderStatus,
    prebuildSupport: await findExpoPrebuildSupport(absoluteAppProjectPath),
  };
}

/** Expo is only run from the app's own install; launch never downloads it or looks it up on PATH. */
export function getExpoBinaryPath(appProjectPath: string): string {
  return join(appProjectPath, 'node_modules', '.bin', 'expo');
}

/** The folders that Expo prebuild can create for the platforms of this release. */
export async function listFoldersToCreate(
  settings: LaunchSettings,
  platforms: readonly Platform[],
): Promise<NativeFolder[]> {
  const foldersToCreate: NativeFolder[] = [];

  // Checked one at a time, in release order, so the prompt lists them in that order.
  for (const platform of platforms) {
    const appProjectPath = pickAppProjectPath(settings, platform);
    const hasNoApp = appProjectPath == null;

    if (hasNoApp) {
      continue;
    }

    // biome-ignore lint/performance/noAwaitInLoops: the folders are checked in release order.
    const nativeFolder = await findNativeFolder(appProjectPath, platform);
    const canPrebuildCreateFolder =
      nativeFolder.folderStatus == 'missing' && nativeFolder.prebuildSupport == 'ready';

    if (canPrebuildCreateFolder) {
      foldersToCreate.push(nativeFolder);
    }
  }

  return foldersToCreate;
}

/**
 * Asks once, then runs Expo prebuild for each missing folder. Folders that prebuild cannot
 * create are left to the doctor, which fails the release before this runs.
 */
export async function createMissingNativeFolders(
  settings: LaunchSettings,
  platforms: readonly Platform[],
  approval: PrebuildApproval,
): Promise<void> {
  const foldersToCreate = await listFoldersToCreate(settings, platforms);
  const hasNoFoldersToCreate = foldersToCreate.length == 0;

  if (hasNoFoldersToCreate) {
    return;
  }

  const missingFolderList = foldersToCreate
    .map(function pickFolderPath(nativeFolder) {
      return nativeFolder.folderPath;
    })
    .join(' and ');

  await confirmChange(
    approval,
    `${missingFolderList} missing. Run Expo prebuild to create it? It may change package.json scripts and dependencies, installs packages, and needs network. Commit or stash your changes first.`,
  );

  // Each prebuild installs packages in the same project, so they run one after another.
  for (const nativeFolder of foldersToCreate) {
    // biome-ignore lint/performance/noAwaitInLoops: prebuilds share one project and run in order.
    await runExpoPrebuild(nativeFolder, approval.runner);
  }
}

async function runExpoPrebuild(nativeFolder: NativeFolder, runner: CommandRunner): Promise<void> {
  const expoBinaryPath = getExpoBinaryPath(nativeFolder.appProjectPath);

  try {
    // Fixed arguments only. Never --clean: it deletes native folders.
    await runner.run(expoBinaryPath, ['prebuild', '--platform', nativeFolder.platform], {
      cwd: nativeFolder.appProjectPath,
      stdin: '',
      timeLimitMs: PREBUILD_TIME_LIMIT_MS,
    });
  } catch (error) {
    const errorTail = pickErrorTail(pickErrorMessage(error));

    throw new Error(
      `Expo prebuild for ${nativeFolder.platform} failed in ${nativeFolder.appProjectPath}.\n${errorTail}\nIf it left a half-made ${nativeFolder.folderPath}, delete it or run npx expo prebuild --clean --platform ${nativeFolder.platform} yourself, then try again.`,
    );
  }

  const folderStatus = await findNativeFolderStatus(nativeFolder.folderPath);
  const isFolderCreated = folderStatus == 'present';

  if (!isFolderCreated) {
    throw new Error(
      `Expo prebuild finished, but ${nativeFolder.folderPath} is still not a folder.`,
    );
  }
}

async function findNativeFolderStatus(folderPath: string): Promise<NativeFolderStatus> {
  try {
    const folderStats = await stat(folderPath);
    const isFolder = folderStats.isDirectory();

    if (isFolder) {
      return 'present';
    }

    return 'not-a-folder';
  } catch (error) {
    if (isMissingPathError(error)) {
      return 'missing';
    }

    throw error;
  }
}

/** Expo is declared by its npm package name: https://docs.expo.dev/bare/installing-expo-modules/ */
async function findExpoPrebuildSupport(appProjectPath: string): Promise<ExpoPrebuildSupport> {
  const packageManifestPath = join(appProjectPath, 'package.json');
  let packageManifest: string;

  try {
    packageManifest = await readFile(packageManifestPath, 'utf8');
  } catch (error) {
    if (isMissingPathError(error)) {
      return 'not-expo';
    }

    throw error;
  }

  const packageFields = requireFields(
    parseDocument(packageManifest, packageManifestPath),
    packageManifestPath,
  );
  const isExpoDeclared =
    hasDeclaredExpo(packageFields['dependencies']) ||
    hasDeclaredExpo(packageFields['devDependencies']);

  if (!isExpoDeclared) {
    return 'not-expo';
  }

  const isExpoInstalled = await hasFile(getExpoBinaryPath(appProjectPath));

  if (!isExpoInstalled) {
    return 'expo-not-installed';
  }

  return 'ready';
}

function hasDeclaredExpo(dependencyList: unknown): boolean {
  const dependencyVersions = pickFields(dependencyList);
  const hasDependencyVersions = dependencyVersions != null;

  if (!hasDependencyVersions) {
    return false;
  }

  return Object.hasOwn(dependencyVersions, 'expo');
}

async function hasFile(path: string): Promise<boolean> {
  try {
    const fileStats = await stat(path);

    return fileStats.isFile();
  } catch (error) {
    if (isMissingPathError(error)) {
      return false;
    }

    throw error;
  }
}

function isMissingPathError(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code == 'ENOENT';
}

/**
 * Keeps the first line, where the runner says why the command stopped (an exit code or the time
 * limit), and the end of the rest, where Expo prints the reason it failed.
 */
function pickErrorTail(errorMessage: string): string {
  const [firstLine = '', ...laterLines] = errorMessage.split('\n');
  // The runner glues the start of stderr onto this line, so it is capped too.
  const stopReason = firstLine.slice(0, ERROR_TAIL_CHARACTER_LIMIT);
  const lastLines = laterLines.slice(-ERROR_TAIL_LINE_LIMIT).join('\n');
  const isTooLong = lastLines.length > ERROR_TAIL_CHARACTER_LIMIT;

  if (isTooLong) {
    return `${stopReason}\n${lastLines.slice(-ERROR_TAIL_CHARACTER_LIMIT)}`;
  }

  return `${stopReason}\n${lastLines}`;
}

function pickAppProjectPath(settings: LaunchSettings, platform: Platform): string | null {
  switch (platform) {
    case 'ios':
      return settings.ios?.projectPath ?? null;
    case 'android':
      return settings.android?.projectPath ?? null;
    default:
      throw new Error('Unknown platform.');
  }
}
