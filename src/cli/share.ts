import { access } from 'node:fs/promises';
import { parseArgs } from 'node:util';

import { childProcessRunner, type CommandRunner } from '#src/command-runner';
import { confirmChange } from '#src/confirm-change';
import {
  createPlayAppSharingClient,
  uploadSharedBundle,
  type PlayAppSharingClient,
} from '#src/google-play/app-sharing';
import type { KeychainRunner } from '#src/keychain';
import { loadGoogleCredentials } from '#src/store-credentials';
import { loadUploadKeystore } from '#src/saved-upload-keystore';
import { compileAndroid } from '#src/release/compile-android';
import { loadLaunchSettings, requireAndroidApp } from '#src/settings/launch-settings';
import type { AndroidAppSettings } from '#src/settings/android-app';
import { type CliUi, printAgentReport } from '#src/cli/ui';

export interface ShareCommandRequest {
  ui: CliUi;
  out?: (message: string) => void;
  settingsPath?: string | undefined;
  aabPath?: string | undefined;
  yes: boolean;
  isAgentReportRequested?: boolean;
  dependencies?: ShareDependencies;
}

interface ShareDependencies {
  runner?: CommandRunner;
  secrets?: KeychainRunner;
  loadServiceAccountKey?: (packageName: string) => Promise<string>;
  createAppSharingClient?: (serviceAccountKey: string) => PlayAppSharingClient;
}

export function parseShareArguments(commandArguments: string[]) {
  const { values: flags } = parseArgs({
    args: commandArguments,
    options: {
      config: { type: 'string' },
      aab: { type: 'string' },
      yes: { type: 'boolean', short: 'y', default: false },
      json: { type: 'boolean', default: false },
    },
  });

  return {
    settingsPath: flags.config,
    aabPath: flags.aab,
    yes: flags.yes,
    isAgentReportRequested: flags.json,
  };
}

/** Builds the release AAB, or takes --aab, and uploads it to Play internal app sharing. */
export async function runShareCommand(shareCommand: ShareCommandRequest): Promise<void> {
  const settings = await loadLaunchSettings(shareCommand.settingsPath);
  const androidApp = requireAndroidApp(settings);
  const out = shareCommand.out ?? console.log;
  const isAgentReportRequested = shareCommand.isAgentReportRequested == true;

  if (!isAgentReportRequested) {
    shareCommand.ui.intro('launch share');
  }

  const dependencies = { ...shareCommand.dependencies };
  const aabPath = await getAabToShare({
    requestedAabPath: shareCommand.aabPath,
    androidApp,
    dependencies,
  });

  // Checked here so a missing --aab fails before the confirmation prompt.
  await access(aabPath);
  await confirmChange(
    { yes: shareCommand.yes, confirmation: shareCommand.ui },
    `Upload ${aabPath} to Play internal app sharing for ${androidApp.packageName}?`,
  );

  const loadServiceAccountKey = dependencies.loadServiceAccountKey ?? loadGoogleCredentials;
  const serviceAccountKey = await loadServiceAccountKey(androidApp.packageName);
  const createAppSharingClient = dependencies.createAppSharingClient ?? createPlayAppSharingClient;
  const appSharingClient = createAppSharingClient(serviceAccountKey);
  const sharedBundle = await uploadSharedBundle(appSharingClient, {
    packageName: androidApp.packageName,
    aabPath,
  });

  if (isAgentReportRequested) {
    printAgentReport(out, 'share', { sharedBundle });

    return;
  }

  shareCommand.ui.note(sharedBundle.downloadUrl, 'Install link');
  shareCommand.ui.outro(
    'Shared. Testers open the link on a device signed in to an allowed account.',
  );
}

interface AabToShareOptions {
  requestedAabPath: string | undefined;
  androidApp: AndroidAppSettings;
  dependencies: ShareDependencies;
}

async function getAabToShare({
  requestedAabPath,
  androidApp,
  dependencies,
}: AabToShareOptions): Promise<string> {
  if (requestedAabPath != null) {
    return requestedAabPath;
  }

  const foundKeystore = await loadUploadKeystore(androidApp.packageName, dependencies.secrets);

  // Internal app sharing accepts a version code Play already has, so the settings number is enough.
  // @see https://support.google.com/googleplay/android-developer/answer/9844679
  return compileAndroid({
    app: androidApp,
    versionCode: androidApp.versionCode,
    runner: dependencies.runner ?? childProcessRunner,
    uploadKeystore: foundKeystore?.uploadKeystore ?? null,
  });
}
