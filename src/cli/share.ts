import { access } from 'node:fs/promises';
import { parseArgs } from 'node:util';

import { childProcessRunner } from '#src/command-runner';
import { confirmChange } from '#src/confirm-change';
import { createPlayAppSharingClient, uploadSharedBundle } from '#src/google-play/play-app-sharing';
import { loadGoogleCredentials, loadUploadKeystore } from '#src/keychain';
import { compileAndroid } from '#src/release/compile-app';
import {
  loadLaunchSettings,
  requireAndroidApp,
  type AndroidAppSettings,
} from '#src/settings/launch-settings';
import { type CliUi, printAgentReport } from '#src/cli/ui';

export interface ShareCommandRequest {
  ui: CliUi;
  out?: (message: string) => void;
  settingsPath?: string | undefined;
  aabPath?: string | undefined;
  yes: boolean;
  isAgentReportRequested?: boolean;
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
export async function runShareCommand(request: ShareCommandRequest): Promise<void> {
  const settings = await loadLaunchSettings(request.settingsPath);
  const androidApp = requireAndroidApp(settings);
  const out = request.out ?? console.log;
  const isAgentReportRequested = request.isAgentReportRequested == true;

  if (!isAgentReportRequested) {
    request.ui.intro('launch share');
  }

  const aabPath = await getAabToShare(request.aabPath, androidApp);

  // Checked here so a missing --aab fails before the confirmation prompt.
  await access(aabPath);
  await confirmChange(
    { yes: request.yes, confirmation: request.ui },
    `Upload ${aabPath} to Play internal app sharing for ${androidApp.packageName}?`,
  );

  const serviceAccountKey = await loadGoogleCredentials(androidApp.packageName);
  const sharedBundle = await uploadSharedBundle(createPlayAppSharingClient(serviceAccountKey), {
    packageName: androidApp.packageName,
    aabPath,
  });

  if (isAgentReportRequested) {
    printAgentReport(out, 'share', { sharedBundle });

    return;
  }

  request.ui.note(sharedBundle.downloadUrl, 'Install link');
  request.ui.outro('Shared. Testers open the link on a device signed in to an allowed account.');
}

async function getAabToShare(
  requestedAabPath: string | undefined,
  androidApp: AndroidAppSettings,
): Promise<string> {
  const hasRequestedAab = requestedAabPath != null;

  if (hasRequestedAab) {
    return requestedAabPath;
  }

  const foundKeystore = await loadUploadKeystore(androidApp.packageName);

  // Internal app sharing accepts a version code Play already has, so the settings number is enough.
  // @see https://support.google.com/googleplay/android-developer/answer/9844679
  return compileAndroid(
    androidApp,
    androidApp.versionCode,
    childProcessRunner,
    foundKeystore?.uploadKeystore ?? null,
  );
}
