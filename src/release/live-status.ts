// Read-only store state for agents. No release side effects.

import { createAppleClient, type AppleCredentials, type AppleLiveStatus } from '../apple/client.ts';
import {
  createPlayClient,
  type PlayEditClient,
  type PlayTrackStatus,
  getPlayTrack,
} from '../google-play/play-releases.ts';
import { loadGoogleCredentials } from '../keychain.ts';
import type { LaunchSettings } from '../settings/launch-settings.ts';

export interface LiveStatus {
  ios: AppleLiveStatus | null;
  android: PlayTrackStatus | null;
}

export interface LiveStatusDependencies {
  appleCredentials?: AppleCredentials;
  appleFetch?: typeof fetch;
  loadServiceAccountKey?: (packageName: string) => Promise<string>;
  createPlayEditClient?: (serviceAccountKey: string) => PlayEditClient;
}

export async function getLiveStatus(
  settings: LaunchSettings,
  dependencies: LiveStatusDependencies = {},
): Promise<LiveStatus> {
  let ios: AppleLiveStatus | null = null;
  let android: PlayTrackStatus | null = null;
  const iosApp = settings.ios;
  const hasIosApp = iosApp != null;

  if (hasIosApp) {
    ios = await getAppleLiveStatus(iosApp.bundleId, iosApp.version, dependencies);
  }

  const androidApp = settings.android;
  const hasAndroidApp = androidApp != null;

  if (hasAndroidApp) {
    android = await getPlayLiveStatus(androidApp.packageName, androidApp.track, dependencies);
  }

  return { ios, android };
}

async function getAppleLiveStatus(
  bundleId: string,
  version: string,
  dependencies: LiveStatusDependencies,
): Promise<AppleLiveStatus> {
  const client = await createAppleClient(dependencies.appleCredentials, dependencies.appleFetch);
  const app = await client.findApp(bundleId);

  return client.getStoreStatus(app.id, version);
}

async function getPlayLiveStatus(
  packageName: string,
  track: string,
  dependencies: LiveStatusDependencies,
): Promise<PlayTrackStatus> {
  const loadServiceAccountKey = dependencies.loadServiceAccountKey ?? loadGoogleCredentials;
  const serviceAccountKey = await loadServiceAccountKey(packageName);
  const createPlayEditClient = dependencies.createPlayEditClient ?? createPlayClient;
  const play = createPlayEditClient(serviceAccountKey);

  return getPlayTrack(play, packageName, track);
}
