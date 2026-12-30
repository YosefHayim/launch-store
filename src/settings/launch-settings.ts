// launch.config.ts is plain data. Node 24 runs the TypeScript file directly.

import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { requireFields, requireKnownFields, requireString } from '#src/unknown-fields';
import { type IosAppSettings, parseIosAppSettings } from '#src/settings/ios-app';
import { type AndroidAppSettings, parseAndroidAppSettings } from '#src/settings/android-app';

export type Platform = 'ios' | 'android';

/**
 * Where upload takes the build number and version code, as in Expo's cli.appVersionSource.
 * remote: one above the highest number the store already has, and never below the settings.
 * local: exactly ios.buildNumber and android.versionCode.
 * @see https://docs.expo.dev/build-reference/app-versions/
 */
export type AppVersionSource = 'remote' | 'local';

export interface LaunchSettings {
  name: string;
  projectPath: string;
  /** remote when absent. */
  appVersionSource?: AppVersionSource | undefined;
  ios?: IosAppSettings | undefined;
  android?: AndroidAppSettings | undefined;
}

const LAUNCH_SETTING_NAMES = [
  'name',
  'projectPath',
  'appVersionSource',
  'ios',
  'android',
] as const satisfies readonly (keyof LaunchSettings)[];

export function defineConfig(settings: LaunchSettings): LaunchSettings {
  return parseLaunchSettings(settings);
}

export async function loadLaunchSettings(settingsPath?: string): Promise<LaunchSettings> {
  const fullPath = resolve(process.cwd(), settingsPath ?? 'launch.config.ts');
  const loaded: unknown = await import(pathToFileURL(fullPath).href);
  const fields = requireFields(loaded, 'launch.config.ts module');
  const candidate = fields['default'];

  if (candidate == null) {
    throw new Error(`${fullPath} needs a default export with the launch settings.`);
  }

  return parseLaunchSettings(candidate);
}

export function parseLaunchSettings(candidate: unknown): LaunchSettings {
  const fields = requireKnownFields(candidate, LAUNCH_SETTING_NAMES, 'launch.config.ts');
  const name = requireString(fields, 'name', 'name');
  const projectPath = requireString(fields, 'projectPath', 'projectPath');
  const iosApp = parseIosAppSettings(fields['ios']);
  const androidApp = parseAndroidAppSettings(fields['android']);
  const hasNoApp = iosApp == null && androidApp == null;

  if (hasNoApp) {
    throw new Error('launch.config.ts needs an ios or android block.');
  }

  const settings: LaunchSettings = {
    name,
    projectPath,
    appVersionSource: parseAppVersionSource(fields['appVersionSource']),
    ios: iosApp ?? undefined,
    android: androidApp ?? undefined,
  };

  deleteUnsetSettings(settings);

  if (iosApp != null) {
    deleteUnsetSettings(iosApp);
  }

  if (androidApp != null) {
    deleteUnsetSettings(androidApp);
  }

  return settings;
}

/** A setting the file leaves out has no key at all, so two equal settings files compare as equal. */
function deleteUnsetSettings(
  settingsBlock: LaunchSettings | IosAppSettings | AndroidAppSettings,
): void {
  for (const [settingName, setting] of Object.entries(settingsBlock)) {
    if (setting == null) {
      Reflect.deleteProperty(settingsBlock, settingName);
    }
  }
}

function parseAppVersionSource(candidate: unknown): AppVersionSource | undefined {
  switch (candidate) {
    case undefined:
    case null:
      return undefined;
    case 'remote':
    case 'local':
      return candidate;
    default:
      throw new Error('appVersionSource must be remote or local.');
  }
}

/** True when upload takes the numbers exactly from the settings. */
export function isLocalAppVersionSource(settings: LaunchSettings): boolean {
  return settings.appVersionSource == 'local';
}

export function requireIosApp(settings: LaunchSettings): IosAppSettings {
  const iosApp = settings.ios;

  if (iosApp == null) {
    throw new Error('launch.config.ts has no ios block.');
  }

  return iosApp;
}

export function requireAndroidApp(settings: LaunchSettings): AndroidAppSettings {
  const androidApp = settings.android;

  if (androidApp == null) {
    throw new Error('launch.config.ts has no android block.');
  }

  return androidApp;
}
