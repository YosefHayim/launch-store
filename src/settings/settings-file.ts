import type { IosAppSettings } from '#src/settings/ios-app';
import type { AndroidAppSettings } from '#src/settings/android-app';
import type { LaunchSettings } from '#src/settings/launch-settings';

const IOS_SETTINGS_IN_FILE_ORDER = [
  'name',
  'bundleId',
  'version',
  'buildNumber',
  'scheme',
  'projectPath',
  'releaseType',
  'submissionDetails',
  'listing',
  'screenshots',
  'testers',
  'inAppPurchases',
  'subscriptionGroups',
  'price',
  'countries',
  'accessibility',
  'walletIds',
  'euDistribution',
  'appEvents',
  'customProductPages',
  'appClip',
  'gameCenter',
  'experiments',
  'testflight',
  'vendorNumber',
] as const satisfies readonly (keyof IosAppSettings)[];

const ANDROID_SETTINGS_IN_FILE_ORDER = [
  'name',
  'packageName',
  'version',
  'versionCode',
  'track',
  'projectPath',
  'releaseNotes',
  'rolloutFraction',
  'listing',
  'images',
  'dataSafety',
  'testers',
  'oneTimeProducts',
  'subscriptions',
  'countries',
] as const satisfies readonly (keyof AndroidAppSettings)[];

export function createLaunchSettingsFileCode(settings: LaunchSettings): string {
  const lines: string[] = [
    "import type { LaunchSettings } from 'launch-store';",
    '',
    'export default {',
    `  name: ${JSON.stringify(settings.name)},`,
    `  projectPath: ${JSON.stringify(settings.projectPath)},`,
  ];
  const { appVersionSource, ios: iosApp, android: androidApp } = settings;

  if (appVersionSource != null) {
    lines.push(`  appVersionSource: ${JSON.stringify(appVersionSource)},`);
  }

  if (iosApp != null) {
    lines.push('  ios: {');

    for (const settingName of IOS_SETTINGS_IN_FILE_ORDER) {
      const setting = iosApp[settingName];

      if (setting != null) {
        lines.push(`    ${settingName}: ${JSON.stringify(setting)},`);
      }
    }

    lines.push('  },');
  }

  if (androidApp != null) {
    lines.push('  android: {');

    for (const settingName of ANDROID_SETTINGS_IN_FILE_ORDER) {
      const setting = androidApp[settingName];

      if (setting != null) {
        lines.push(`    ${settingName}: ${JSON.stringify(setting)},`);
      }
    }

    lines.push('  },');
  }

  lines.push('} satisfies LaunchSettings;', '');

  return lines.join('\n');
}
