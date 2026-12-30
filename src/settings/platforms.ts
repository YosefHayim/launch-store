import type { LaunchSettings, Platform } from '#src/settings/launch-settings';

/** The platform the user asked for, or every platform in the settings. */
export function pickPlatforms(
  settings: LaunchSettings,
  requested: Platform | undefined,
): Platform[] {
  if (requested != null) {
    return [requested];
  }

  const platforms: Platform[] = [];

  if (settings.ios != null) {
    platforms.push('ios');
  }

  if (settings.android != null) {
    platforms.push('android');
  }

  return platforms;
}
