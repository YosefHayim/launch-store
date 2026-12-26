// Read-only store state for agents. No release side effects.

import { findApp } from '#src/apple/apps';
import { getStoreStatus, type AppleLiveStatus } from '#src/apple/store-status';
import { createAppleClient } from '#src/apple/client';
import type { AppleCredentials } from '#src/apple/token';
import {
  createPlayClient,
  type PlayEditClient,
  type PlayTrackStatus,
} from '#src/google-play/client';
import { listPlayTracks } from '#src/google-play/tracks';
import { loadGoogleCredentials } from '#src/store-credentials';
import type { LaunchSettings } from '#src/settings/launch-settings';

export interface LiveStatus {
  ios: AppleLiveStatus | null;
  /** The configured Play track. */
  android: PlayTrackStatus | null;
  /** Every Play track with its releases, the configured one included. */
  androidTracks: PlayTrackStatus[] | null;
}

interface PlayLiveStatus {
  configuredTrack: PlayTrackStatus;
  allTracks: PlayTrackStatus[];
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
  let androidTracks: PlayTrackStatus[] | null = null;
  const iosApp = settings.ios;

  if (iosApp != null) {
    ios = await getAppleLiveStatus(iosApp.bundleId, iosApp.version, dependencies);
  }

  const androidApp = settings.android;

  if (androidApp != null) {
    const playStatus = await getPlayLiveStatus(
      androidApp.packageName,
      androidApp.track,
      dependencies,
    );

    android = playStatus.configuredTrack;
    androidTracks = playStatus.allTracks;
  }

  return { ios, android, androidTracks };
}

async function getAppleLiveStatus(
  bundleId: string,
  version: string,
  dependencies: LiveStatusDependencies,
): Promise<AppleLiveStatus> {
  const client = await createAppleClient(dependencies.appleCredentials, dependencies.appleFetch);
  const app = await findApp(client, bundleId);

  return getStoreStatus(client, app.id, version);
}

async function getPlayLiveStatus(
  packageName: string,
  track: string,
  dependencies: LiveStatusDependencies,
): Promise<PlayLiveStatus> {
  const loadServiceAccountKey = dependencies.loadServiceAccountKey ?? loadGoogleCredentials;
  const serviceAccountKey = await loadServiceAccountKey(packageName);
  const createPlayEditClient = dependencies.createPlayEditClient ?? createPlayClient;
  const play = createPlayEditClient(serviceAccountKey);

  const allTracks = await listPlayTracks(play, packageName);
  const listedConfiguredTrack = allTracks.find(function isConfiguredTrack(playTrack) {
    return playTrack.track == track;
  });

  // Play lists only tracks that exist; an unused configured track has no releases.
  if (listedConfiguredTrack == null) {
    return { configuredTrack: { track, releases: [] }, allTracks };
  }

  return { configuredTrack: listedConfiguredTrack, allTracks };
}
