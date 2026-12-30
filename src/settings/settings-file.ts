import { writeFile } from 'node:fs/promises';
import { basename } from 'node:path';

import { type ChangeConfirmation, confirmChange } from '#src/confirm-change';
import { ANDROID_SETTING_NAMES } from '#src/settings/android-app';
import { IOS_SETTING_NAMES } from '#src/settings/ios-app';
import type { LaunchSettings } from '#src/settings/launch-settings';

interface SettingsFileRewrite {
  settingsPath: string;
  settings: LaunchSettings;
  question: string;
  ui: ChangeConfirmation & { warn(message: string): void };
  /** Skips the question, not the warning. */
  yes: boolean;
  /** False when the command prints JSON, where a warning would break the report. */
  shouldWarn: boolean;
}

/** Replaces a settings file the user already has, after a warning and one question. */
export async function rewriteSettingsFile(rewrite: SettingsFileRewrite): Promise<void> {
  const { settingsPath, settings, question, ui, yes, shouldWarn } = rewrite;

  if (shouldWarn) {
    ui.warn(`Rewriting ${basename(settingsPath)} drops its comments and formatting.`);
  }

  await confirmChange({ yes, confirmation: ui }, question);

  const settingsFileCode = createLaunchSettingsFileCode(settings);

  await writeFile(settingsPath, settingsFileCode, 'utf8');
}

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

    for (const settingName of IOS_SETTING_NAMES) {
      const setting = iosApp[settingName];

      if (setting != null) {
        lines.push(`    ${settingName}: ${JSON.stringify(setting)},`);
      }
    }

    lines.push('  },');
  }

  if (androidApp != null) {
    lines.push('  android: {');

    for (const settingName of ANDROID_SETTING_NAMES) {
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
