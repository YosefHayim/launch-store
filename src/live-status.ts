// Read-only store state for agents. No release side effects.

import { createAppleClient, type AppleCredentials, type AppleLiveState } from './apple/client.ts';
import {
  createPlayClient,
  type PlayEditClient,
  type PlayTrackStatus,
  readPlayTrack,
} from './google-play.ts';
import { readGoogleCredentials } from './keychain.ts';
import type { LaunchConfig } from './launch-settings.ts';

export interface LiveStatus {
  ios: AppleLiveState | null;
  android: PlayTrackStatus | null;
}

export interface LiveDependencies {
  appleCredentials?: AppleCredentials;
  appleFetch?: typeof fetch;
  googleServiceAccount?: (packageName: string) => Promise<string>;
  createPlayClient?: (serviceAccountJson: string) => PlayEditClient;
}

export async function readLiveStatus(
  config: LaunchConfig,
  dependencies: LiveDependencies = {},
): Promise<LiveStatus> {
  let ios: AppleLiveState | null = null;
  let android: PlayTrackStatus | null = null;
  const iosApp = config.ios;
  const hasIosApp = iosApp != null;

  if (hasIosApp) {
    ios = await readAppleLiveState(iosApp.bundleId, iosApp.version, dependencies);
  }

  const androidApp = config.android;
  const hasAndroidApp = androidApp != null;

  if (hasAndroidApp) {
    android = await readPlayLiveState(androidApp.packageName, androidApp.track, dependencies);
  }

  return { ios, android };
}

async function readAppleLiveState(
  bundleId: string,
  version: string,
  dependencies: LiveDependencies,
): Promise<AppleLiveState> {
  const client = await createAppleClient(dependencies.appleCredentials, dependencies.appleFetch);
  const app = await client.findApp(bundleId);

  return client.readStoreState(app.id, version);
}

async function readPlayLiveState(
  packageName: string,
  track: string,
  dependencies: LiveDependencies,
): Promise<PlayTrackStatus> {
  const loadServiceAccountKey = dependencies.googleServiceAccount ?? readGoogleCredentials;
  const serviceAccountKey = await loadServiceAccountKey(packageName);
  const createPlayEditClient = dependencies.createPlayClient ?? createPlayClient;
  const play = createPlayEditClient(serviceAccountKey);

  return readPlayTrack(play, packageName, track);
}
