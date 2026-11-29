// The one release flow. Every step is visible here.

import { AppleClient } from './apple/client.ts';
import { runDoctor, type DoctorCheck } from './apple/doctor.ts';
import { ensureSigning, hasStoredIdentity } from './apple/signing.ts';
import { uploadIpa, waitForBuild, type UploadDependencies } from './apple/upload.ts';
import { compileAndroid, compileIos } from './build.ts';
import { createPlayClient, releaseToPlay, type PlayEditClient } from './google/play.ts';
import {
  readAppleCredentials,
  readGoogleCredentials,
  systemSecretRunner,
  type SecretRunner,
} from './keychain.ts';
import { readState, recordShip } from './state.ts';
import { systemRunner } from './process.ts';
import type {
  AppleCredentials,
  CommandRunner,
  LaunchConfig,
  Platform,
  ShipResult,
  SigningAssets,
} from './types.ts';

export interface ShipConfirmation {
  confirm(message: string): Promise<boolean>;
}

export interface ShipDependencies {
  runner?: CommandRunner;
  secrets?: SecretRunner;
  yes?: boolean;
  confirmation?: ShipConfirmation;
  appleCredentials?: AppleCredentials;
  appleClient?: AppleClient;
  playServiceAccount?: (packageName: string) => Promise<string>;
  playClient?: (serviceAccountJson: string) => PlayEditClient;
  upload?: UploadDependencies;
  doctor?: (config: LaunchConfig) => Promise<DoctorCheck[]>;
}

export interface ShipOptions {
  config: LaunchConfig;
  platforms: readonly Platform[];
  dependencies?: ShipDependencies;
}

export async function ship(options: ShipOptions): Promise<ShipResult[]> {
  const dependencies = options.dependencies ?? {};
  const runner = dependencies.runner ?? systemRunner;
  const results: ShipResult[] = [];
  let signing: SigningAssets | undefined;

  async function shipPlatform(index: number): Promise<void> {
    const platform = options.platforms[index];
    const isDone = platform == null;

    if (isDone) {
      return;
    }

    const isIos = platform == 'ios';
    const isAndroid = platform == 'android';

    if (!isIos && !isAndroid) {
      throw new Error('Unknown platform.');
    }

    if (isIos) {
      const app = requireIosConfig(options.config);
      const shipped = await shipIos(app, dependencies, runner, signing);

      results.push(shipped.result);
      signing = shipped.signing;

      return shipPlatform(index + 1);
    }

    const app = requireAndroidConfig(options.config);

    results.push(await shipAndroid(app, dependencies, runner));

    return shipPlatform(index + 1);
  }

  await preflight(options.config, dependencies);
  await confirmShip(dependencies, 'Build and submit this release?');

  await shipPlatform(0);

  await recordShip(options.config.projectPath, results, signing);

  return results;
}

async function preflight(config: LaunchConfig, dependencies: ShipDependencies): Promise<void> {
  const checks = await (dependencies.doctor ?? runDoctor)(config);
  const failures = checks.filter(function isFailure(check) {
    return check.status == 'fail';
  });
  const hasFailures = failures.length > 0;

  if (hasFailures) {
    const details = failures
      .map(function describe(check) {
        return `- ${check.label}: ${check.detail}`;
      })
      .join('\n');

    throw new Error(`Preflight failed:\n${details}`);
  }
}

async function shipIos(
  app: NonNullable<LaunchConfig['ios']>,
  dependencies: ShipDependencies,
  runner: CommandRunner,
  existingSigning: SigningAssets | undefined,
): Promise<{ result: ShipResult; signing: SigningAssets }> {
  const client = await pickAppleClient(dependencies);
  const appleApp = await client.findApp(app.bundleId);
  const stored = await readState(app.projectPath);
  const previous = stored.signing?.ios;
  const secrets = dependencies.secrets ?? systemSecretRunner;

  const hasIdentity = await hasUsableIdentity(previous, secrets);
  const signingSource = pickSigningSource(previous, hasIdentity, existingSigning);
  const signing = await ensureSigning(
    client,
    { appName: app.name, bundleId: app.bundleId, version: app.version },
    { runner, secrets },
    signingSource,
  );

  const ipaPath = await compileIos(app, signing, runner);

  await uploadIpa(
    client,
    {
      appId: appleApp.id,
      bundleId: app.bundleId,
      version: app.version,
      buildNumber: app.buildNumber,
      ipaPath,
    },
    dependencies.upload,
  );

  const build = await waitForBuild(
    client,
    appleApp.id,
    app.version,
    app.buildNumber,
    dependencies.upload,
  );
  const versionId = await client.ensureVersion(
    appleApp.id,
    app.version,
    build.id,
    app.releaseType ?? 'afterApproval',
  );

  await client.submitForReview(appleApp.id, versionId);

  return {
    signing,
    result: {
      platform: 'ios',
      artifact: ipaPath,
      uploaded: true,
      submitted: true,
      details: [
        `Bundle ID ${app.bundleId} ready`,
        `Certificate ${signing.certificateName}`,
        `Profile ${signing.profileName}`,
        `Build ${String(app.buildNumber)} processed`,
        `Review submission ${versionId}`,
      ],
    },
  };
}

async function shipAndroid(
  app: NonNullable<LaunchConfig['android']>,
  dependencies: ShipDependencies,
  runner: CommandRunner,
): Promise<ShipResult> {
  const serviceAccount = await readPlayServiceAccount(app.packageName, dependencies);
  const aabPath = await compileAndroid(app, runner);
  const client = pickPlayClient(serviceAccount, dependencies);

  const versionCode = await releaseToPlay(client, {
    app,
    aabPath,
    serviceAccountJson: serviceAccount,
  });

  return {
    platform: 'android',
    artifact: aabPath,
    uploaded: true,
    submitted: true,
    details: [
      `Package ${app.packageName} ready`,
      `Version code ${versionCode}`,
      `Track ${app.track}`,
    ],
  };
}

function requireIosConfig(config: LaunchConfig): NonNullable<LaunchConfig['ios']> {
  if (config.ios != null) {
    return config.ios;
  }

  throw new Error('launch.config.ts has no ios block.');
}

function requireAndroidConfig(config: LaunchConfig): NonNullable<LaunchConfig['android']> {
  if (config.android != null) {
    return config.android;
  }

  throw new Error('launch.config.ts has no android block.');
}

async function pickAppleClient(dependencies: ShipDependencies): Promise<AppleClient> {
  const suppliedClient = dependencies.appleClient;

  if (suppliedClient != null) {
    return suppliedClient;
  }

  const credentials = await pickAppleCredentials(dependencies);

  return new AppleClient(credentials);
}

async function pickAppleCredentials(dependencies: ShipDependencies): Promise<AppleCredentials> {
  const suppliedCredentials = dependencies.appleCredentials;

  if (suppliedCredentials != null) {
    return suppliedCredentials;
  }

  return readAppleCredentials();
}

async function hasUsableIdentity(
  previous: SigningAssets | undefined,
  secrets: SecretRunner,
): Promise<boolean> {
  if (previous == null) {
    return false;
  }

  return hasStoredIdentity(previous.identityAccount, secrets);
}

function pickSigningSource(
  previous: SigningAssets | undefined,
  hasIdentity: boolean,
  fallback: SigningAssets | undefined,
): SigningAssets | undefined {
  if (!hasIdentity) {
    return fallback;
  }

  if (previous == null) {
    return fallback;
  }

  return previous;
}

async function readPlayServiceAccount(
  packageName: string,
  dependencies: ShipDependencies,
): Promise<string> {
  const supplied = dependencies.playServiceAccount;

  if (supplied == null) {
    return readGoogleCredentials(packageName);
  }

  return supplied(packageName);
}

function pickPlayClient(
  serviceAccountJson: string,
  dependencies: ShipDependencies,
): PlayEditClient {
  const supplied = dependencies.playClient;

  if (supplied == null) {
    return createPlayClient(serviceAccountJson);
  }

  return supplied(serviceAccountJson);
}

async function confirmShip(dependencies: ShipDependencies, message: string): Promise<void> {
  if (dependencies.yes) {
    return;
  }

  if (dependencies.confirmation == null) {
    throw new Error('Confirmation is required. Pass --yes or inject a confirmation handler.');
  }

  const approved = await dependencies.confirmation.confirm(message);

  if (!approved) {
    throw new Error('Cancelled.');
  }
}
