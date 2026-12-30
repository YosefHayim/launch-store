// Test helpers: the demo app most tests use. A test adds the settings it is about.

import type { AndroidAppSettings } from '#src/settings/android-app';
import type { IosAppSettings } from '#src/settings/ios-app';

export const DEMO_PROJECT = { name: 'Demo', projectPath: '.' };

export const DEMO_IOS_APP = {
  name: 'Demo',
  bundleId: 'com.demo.app',
  version: '1.0.0',
  buildNumber: 1,
  scheme: 'Demo',
  projectPath: '.',
} satisfies IosAppSettings;

export const DEMO_ANDROID_APP = {
  name: 'Demo',
  packageName: 'com.demo.app',
  version: '1.0.0',
  versionCode: 1,
  track: 'production',
  projectPath: '.',
} satisfies AndroidAppSettings;
