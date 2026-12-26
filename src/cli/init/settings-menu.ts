import type { LaunchSettings } from '#src/settings/launch-settings';
import type { PromptOption } from '#src/cli/ui';
import type { InitSession } from '#src/cli/init/session';

export type SettingsPart =
  | 'project'
  | 'iosApp'
  | 'iosRelease'
  | 'appleKey'
  | 'addIos'
  | 'androidApp'
  | 'androidRelease'
  | 'playKey'
  | 'addAndroid';

export async function askSettingsParts(
  session: InitSession,
  savedSettings: LaunchSettings,
): Promise<SettingsPart[]> {
  const choices: PromptOption[] = [
    {
      value: 'project',
      label: 'Project name and root',
      hint: `now ${savedSettings.name} in ${savedSettings.projectPath}`,
    },
  ];
  const iosApp = savedSettings.ios;

  if (iosApp != null) {
    choices.push(
      { value: 'iosApp', label: 'iOS bundle ID', hint: `now ${iosApp.bundleId}` },
      {
        value: 'iosRelease',
        label: 'iOS version, build number, scheme, and release',
        hint: `now ${iosApp.version} (${iosApp.buildNumber})`,
      },
      { value: 'appleKey', label: 'Apple API key (.p8 file)' },
    );
  } else {
    choices.push({ value: 'addIos', label: 'Add the iOS app' });
  }

  const androidApp = savedSettings.android;

  if (androidApp != null) {
    choices.push(
      { value: 'androidApp', label: 'Android package name', hint: `now ${androidApp.packageName}` },
      {
        value: 'androidRelease',
        label: 'Android version, version code, track, notes, and rollout',
        hint: `now ${androidApp.version} (${androidApp.versionCode}) on ${androidApp.track}`,
      },
      { value: 'playKey', label: 'Play service account (.json file)' },
    );
  } else {
    choices.push({ value: 'addAndroid', label: 'Add the Android app' });
  }

  const pickedPartNames = await session.ui.chooseMany(
    `${session.settingsFileName} exists. What do you want to change? (Space picks, Enter goes on)`,
    choices,
  );

  return pickedPartNames.map(parseSettingsPart);
}

function parseSettingsPart(pickedValue: string): SettingsPart {
  switch (pickedValue) {
    case 'project':
    case 'iosApp':
    case 'iosRelease':
    case 'appleKey':
    case 'addIos':
    case 'androidApp':
    case 'androidRelease':
    case 'playKey':
    case 'addAndroid':
      return pickedValue;
    default:
      throw new Error(`Unknown choice ${pickedValue}.`);
  }
}
