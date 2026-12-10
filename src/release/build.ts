import {
  createAppleClient,
  type AppleCredentials,
  type AppleReleaseClient,
} from '#src/apple/client';
import { ensureSigning, hasStoredIdentity, type SigningAssets } from '#src/apple/signing';
import { childProcessRunner, type CommandRunner } from '#src/command-runner';
import { confirmChange, type ChangeConfirmation } from '#src/confirm-change';
import { createPlayClient, type PlayEditClient } from '#src/google-play/play-releases';
import {
  loadGoogleCredentials,
  loadUploadKeystore,
  macosKeychainRunner,
  type KeychainRunner,
} from '#src/keychain';
import { runDoctor, type DoctorCheck } from '#src/preflight/doctor';
import { listManualBlockers } from '#src/preflight/manual-blockers';
import {
  findNextIosBuildNumber,
  findNextPlayVersionCode,
  listNextBuildNumbers,
  type NextBuildNumbers,
} from '#src/release/build-numbers';
import { compileAndroid, compileIos } from '#src/release/compile-app';
import { createMissingNativeFolders, listFoldersToCreate } from '#src/release/expo-prebuild';
import { loadLaunchHistory, saveLaunchHistory } from '#src/release/launch-history';
import {
  requireAndroidApp,
  requireIosApp,
  type AndroidAppSettings,
  type IosAppSettings,
  type LaunchSettings,
  type Platform,
} from '#src/settings/launch-settings';

export interface ReleaseReport {
  platform: Platform;
  artifact: string;
  uploaded: boolean;
  submitted: boolean;
  details: string[];
}

export interface BuildDependencies {
  runner?: CommandRunner;
  secrets?: KeychainRunner;
  yes?: boolean;
  confirmation?: ChangeConfirmation;
  appleCredentials?: AppleCredentials;
  appleClient?: AppleReleaseClient;
  loadServiceAccountKey?: (packageName: string) => Promise<string>;
  createPlayEditClient?: (serviceAccountKey: string) => PlayEditClient;
  doctor?: (settings: LaunchSettings) => Promise<DoctorCheck[]>;
}

export interface BuildRequest {
  settings: LaunchSettings;
  platforms: readonly Platform[];
  dependencies?: BuildDependencies;
}

export interface BuildPlanStep {
  platform: Platform;
  step: string;
  detail: string;
}

export interface BuildPlanDependencies {
  doctor?: (settings: LaunchSettings) => Promise<DoctorCheck[]>;
  buildNumberReader?: (settings: LaunchSettings) => Promise<NextBuildNumbers>;
}

interface PlannedBuild {
  step: BuildPlanStep;
  number: number;
  version: string;
}

export interface IosArtifact {
  platform: 'ios';
  app: IosAppSettings;
  client: AppleReleaseClient;
  appId: string;
  signing: SigningAssets;
  buildNumber: number;
  artifact: string;
}

export interface AndroidArtifact {
  platform: 'android';
  app: AndroidAppSettings;
  play: PlayEditClient;
  versionCode: number;
  artifact: string;
}

export async function planBuild(
  settings: LaunchSettings,
  platforms: readonly Platform[],
  dependencies: BuildPlanDependencies = {},
) {
  const selected = selectBuildPlatforms(settings, platforms);
  const checks = await (dependencies.doctor ?? runDoctor)(selected);
  const { prebuildSteps, builds } = await planBuildSteps(
    selected,
    platforms,
    dependencies.buildNumberReader,
  );

  return {
    platforms: [...platforms],
    steps: [...prebuildSteps, ...builds.map(({ step }) => step)],
    checks,
    live: { ios: null, android: null, androidTracks: null },
    manualBlockers: listManualBlockers(selected, checks),
  };
}

export async function planBuildSteps(
  settings: LaunchSettings,
  platforms: readonly Platform[],
  findBuildNumbers = listNextBuildNumbers,
) {
  const numbers = await findBuildNumbers(settings);
  const folders = await listFoldersToCreate(settings, platforms);
  const prebuildSteps: BuildPlanStep[] = folders.map((folder) => ({
    platform: folder.platform,
    step: 'Create native project',
    detail: `Ask, then run Expo prebuild --platform ${folder.platform} in ${folder.appProjectPath} to create ${folder.folderPath}.`,
  }));
  const builds: PlannedBuild[] = [];

  for (const platform of platforms) {
    if (platform == 'ios') {
      const app = settings.ios;
      const number = numbers.ios;
      if (app != null && number != null) {
        builds.push({
          number,
          version: app.version,
          step: {
            platform,
            step: 'Build IPA',
            detail: `Stamp version ${app.version} and build ${String(number)}, archive scheme ${app.scheme}, and export a distribution IPA.`,
          },
        });
      }
    } else {
      const app = settings.android;
      const number = numbers.android;
      if (app != null && number != null) {
        builds.push({
          number,
          version: app.version,
          step: {
            platform,
            step: 'Build AAB',
            detail: `Stamp version ${app.version} and version code ${String(number)} in build.gradle, then run the Gradle release bundle task.`,
          },
        });
      }
    }
  }

  return { prebuildSteps, builds };
}

/** Build the selected platforms without uploading artifacts or updating lastUpload. */
export async function buildApp(request: BuildRequest): Promise<ReleaseReport[]> {
  const settings = selectBuildPlatforms(request.settings, request.platforms);
  const reports: ReleaseReport[] = [];

  for await (const build of buildArtifacts(
    { ...request, settings },
    'Build and sign this release?',
    async (signing) => {
      // Keep a newly provisioned identity reusable even if archiving fails.
      const history = await loadLaunchHistory(settings.projectPath);
      await saveLaunchHistory(settings.projectPath, { ...history, signing: { ios: signing } });
    },
  )) {
    const detail =
      build.platform == 'ios'
        ? `Build ${String(build.buildNumber)}`
        : `Version code ${String(build.versionCode)}`;
    reports.push({
      platform: build.platform,
      artifact: build.artifact,
      uploaded: false,
      submitted: false,
      details: [detail],
    });
  }

  return reports;
}

function selectBuildPlatforms(
  settings: LaunchSettings,
  platforms: readonly Platform[],
): LaunchSettings {
  const selected = { ...settings };
  if (platforms.includes('ios')) {
    requireIosApp(settings);
  } else {
    delete selected.ios;
  }
  if (platforms.includes('android')) {
    requireAndroidApp(settings);
  } else {
    delete selected.android;
  }
  return selected;
}

/** Yield each artifact before starting the next build so uploads can run in between. */
export async function* buildArtifacts(
  { settings, platforms, dependencies = {} }: BuildRequest,
  confirmationMessage: string,
  saveNewSigning?: (signing: SigningAssets) => Promise<void>,
): AsyncGenerator<IosArtifact | AndroidArtifact, void, void> {
  const runner = dependencies.runner ?? childProcessRunner;
  const approval = { yes: dependencies.yes == true, confirmation: dependencies.confirmation };
  await requirePassingChecks(settings, dependencies);
  await createMissingNativeFolders(settings, platforms, { runner, ...approval });
  await confirmChange(approval, confirmationMessage);

  let signing: SigningAssets | undefined;
  for (const platform of platforms) {
    switch (platform) {
      case 'ios': {
        const app = requireIosApp(settings);
        // biome-ignore lint/performance/noAwaitInLoops: native builds are intentionally sequential.
        const artifact = await buildIos(
          app,
          settings,
          dependencies,
          runner,
          signing,
          saveNewSigning,
        );
        signing = artifact.signing;
        yield artifact;
        break;
      }
      case 'android': {
        const app = requireAndroidApp(settings);
        const artifact = await buildAndroid(app, settings, dependencies, runner);
        yield artifact;
        break;
      }
      default:
        throw new Error('Unknown platform.');
    }
  }
}

async function requirePassingChecks(settings: LaunchSettings, dependencies: BuildDependencies) {
  const checks = await (dependencies.doctor ?? runDoctor)(settings);
  const failures = checks.filter((check) => check.status == 'fail');
  if (failures.length > 0) {
    const lines = failures.map((check) => `- ${check.label}: ${check.detail}`);
    throw new Error(`Preflight failed:\n${lines.join('\n')}`);
  }
}

async function buildIos(
  app: IosAppSettings,
  settings: LaunchSettings,
  dependencies: BuildDependencies,
  runner: CommandRunner,
  previousSigning: SigningAssets | undefined,
  saveNewSigning?: (signing: SigningAssets) => Promise<void>,
): Promise<IosArtifact> {
  const client =
    dependencies.appleClient ?? (await createAppleClient(dependencies.appleCredentials));
  const appleApp = await client.findApp(app.bundleId);
  const secrets = dependencies.secrets ?? macosKeychainRunner;
  const history = await loadLaunchHistory(settings.projectPath);
  const storedSigning = history.signing?.ios;
  const signingToReuse =
    storedSigning && (await hasStoredIdentity(storedSigning.identityAccount, secrets))
      ? storedSigning
      : previousSigning;
  const signing = await ensureSigning(
    client,
    { appName: app.name, bundleId: app.bundleId },
    { runner, secrets },
    signingToReuse,
  );
  if (signingToReuse == null) {
    await saveNewSigning?.(signing);
  }
  const buildNumber = await findNextIosBuildNumber(client, appleApp.id, app, settings);
  const artifact = await compileIos(app, buildNumber, signing, runner);
  return { platform: 'ios', app, client, appId: appleApp.id, signing, buildNumber, artifact };
}

async function buildAndroid(
  app: AndroidAppSettings,
  settings: LaunchSettings,
  dependencies: BuildDependencies,
  runner: CommandRunner,
): Promise<AndroidArtifact> {
  const loadServiceAccountKey = dependencies.loadServiceAccountKey ?? loadGoogleCredentials;
  const serviceAccountKey = await loadServiceAccountKey(app.packageName);
  const createPlayEditClient = dependencies.createPlayEditClient ?? createPlayClient;
  const play = createPlayEditClient(serviceAccountKey);
  const versionCode = await findNextPlayVersionCode(play, app, settings);
  const foundKeystore = await loadUploadKeystore(
    app.packageName,
    dependencies.secrets ?? macosKeychainRunner,
  );
  const artifact = await compileAndroid(
    app,
    versionCode,
    runner,
    foundKeystore?.uploadKeystore ?? null,
  );
  return { platform: 'android', app, play, artifact, versionCode };
}
