// Read-only store state for agents. No release side effects.

import { AppleClient, type AppleLiveState } from './apple/client.ts';
import {
  createPlayClient,
  type PlayEditClient,
  type PlayTrackStatus,
  readPlayTrack,
} from './google-play.ts';
import { readAppleCredentials, readGoogleCredentials } from './keychain.ts';
import type { LaunchConfig } from './launch-settings.ts';

export interface LiveStatus {
  ios: AppleLiveState | null;
  android: PlayTrackStatus | null;
}

export interface LiveDependencies {
  appleCredentials?: Awaited<ReturnType<typeof readAppleCredentials>>;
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

  if (config.ios != null) {
    ios = await readAppleLiveState(config.ios.bundleId, config.ios.version, dependencies);
  }

  if (config.android != null) {
    android = await readPlayLiveState(
      config.android.packageName,
      config.android.track,
      dependencies,
    );
  }

  return { ios, android };
}

async function readAppleLiveState(
  bundleId: string,
  version: string,
  dependencies: LiveDependencies,
): Promise<AppleLiveState> {
  const credentials = await pickAppleCredentials(dependencies.appleCredentials);
  const client = new AppleClient(
    credentials,
    dependencies.appleFetch == null ? {} : { fetchImpl: dependencies.appleFetch },
  );
  const app = await client.findApp(bundleId);

  return client.readStoreState(app.id, version);
}

async function readPlayLiveState(
  packageName: string,
  track: string,
  dependencies: LiveDependencies,
): Promise<PlayTrackStatus> {
  const serviceAccount = await pickServiceAccount(packageName, dependencies.googleServiceAccount);
  const clientFactory = dependencies.createPlayClient ?? createPlayClient;
  const play = clientFactory(serviceAccount);

  return readPlayTrack(play, packageName, track);
}

async function pickAppleCredentials(
  supplied: Awaited<ReturnType<typeof readAppleCredentials>> | undefined,
): Promise<Awaited<ReturnType<typeof readAppleCredentials>>> {
  if (supplied != null) {
    return supplied;
  }

  return readAppleCredentials();
}

async function pickServiceAccount(
  packageName: string,
  supplied: ((packageName: string) => Promise<string>) | undefined,
): Promise<string> {
  if (supplied == null) {
    return readGoogleCredentials(packageName);
  }

  return supplied(packageName);
}
