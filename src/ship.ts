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
    if (index >= options.platforms.length) {
      return;
    }

    const platform = options.platforms[index];

    if (platform === 'ios') {
      const app = options.config.ios;

      if (app == null) {
        throw new Error('launch.config.ts has no ios block.');
      }

      const result = await shipIos(app, dependencies, runner, signing);
      results.push(result.result);
      signing = result.signing;
    } else if (platform === 'android') {
      const app = options.config.android;

      if (app == null) {
        throw new Error('launch.config.ts has no android block.');
      }

      results.push(await shipAndroid(app, dependencies, runner));
    } else {
      throw new Error('Unknown platform.');
    }

    return shipPlatform(index + 1);
  }

  await preflight(options.config, dependencies);
  await confirm(dependencies, 'Build and submit this release?');
  await shipPlatform(0);
  await recordShip(options.config.projectPath, results, signing);

  return results;
}

async function preflight(config: LaunchConfig, dependencies: ShipDependencies): Promise<void> {
  const checks = await (dependencies.doctor ?? runDoctor)(config);
  const failures = checks.filter(function isFailure(check) {
    return check.status === 'fail';
  });

  if (failures.length > 0) {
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
  const credentials = dependencies.appleCredentials ?? (await readAppleCredentials());
  const client = dependencies.appleClient ?? new AppleClient(credentials);
  const appleApp = await client.findApp(app.bundleId);
  const stored = await readState(app.projectPath);
  const previous = stored.signing?.ios;
  const hasIdentity =
    previous == null
      ? false
      : await hasStoredIdentity(
          previous.identityAccount,
          dependencies.secrets ?? systemSecretRunner,
        );
  const signing = await ensureSigning(
    client,
    { appName: app.name, bundleId: app.bundleId, version: app.version },
    { runner, secrets: dependencies.secrets ?? systemSecretRunner },
    hasIdentity ? previous : existingSigning,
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
  const versionId = await client.ensureVersion(appleApp.id, app.version, build.id);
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
  const serviceAccount =
    dependencies.playServiceAccount == null
      ? await readGoogleCredentials(app.packageName)
      : await dependencies.playServiceAccount(app.packageName);
  const aabPath = await compileAndroid(app, runner);
  const client =
    dependencies.playClient == null
      ? createPlayClient(serviceAccount)
      : dependencies.playClient(serviceAccount);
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

async function confirm(dependencies: ShipDependencies, message: string): Promise<void> {
  if (dependencies.yes === true) {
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
