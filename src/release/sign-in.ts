// Signs in to a store and gives back a ready client. A test hands in its own client or key.

import { createAppleClient, type AppleRequestClient } from '#src/apple/connection/client';
import type { AppleCredentials } from '#src/apple/connection/token';
import {
  createPlayAppSharingClient,
  type PlayAppSharingClient,
} from '#src/google-play/app-sharing';
import { createPlayClient, type PlayEditClient } from '#src/google-play/client';
import { loadGoogleCredentials } from '#src/store-credentials';

interface AppleSignInDependencies {
  appleClient?: AppleRequestClient;
  appleCredentials?: AppleCredentials;
  appleFetch?: typeof fetch;
}

interface PlayKeyDependencies {
  loadServiceAccountKey?: (packageName: string) => Promise<string>;
}

interface PlaySignInDependencies extends PlayKeyDependencies {
  createPlayEditClient?: (serviceAccountKey: string) => PlayEditClient;
}

interface PlayAppSharingSignInDependencies extends PlayKeyDependencies {
  createAppSharingClient?: (serviceAccountKey: string) => PlayAppSharingClient;
}

interface PlaySignIn {
  play: PlayEditClient;
  serviceAccountKey: string;
}

export async function openAppleClient(
  dependencies: AppleSignInDependencies,
): Promise<AppleRequestClient> {
  if (dependencies.appleClient != null) {
    return dependencies.appleClient;
  }

  return createAppleClient(dependencies.appleCredentials, dependencies.appleFetch);
}

export async function openPlayClient(
  packageName: string,
  dependencies: PlaySignInDependencies,
): Promise<PlayEditClient> {
  const playSignIn = await signInToPlay(packageName, dependencies);

  return playSignIn.play;
}

/** For doctor, which also shows whose key it is. Everything else uses openPlayClient. */
export async function signInToPlay(
  packageName: string,
  dependencies: PlaySignInDependencies,
): Promise<PlaySignIn> {
  const serviceAccountKey = await loadPlayKey(packageName, dependencies);
  const createPlayEditClient = dependencies.createPlayEditClient ?? createPlayClient;
  const play = createPlayEditClient(serviceAccountKey);

  return { play, serviceAccountKey };
}

/** For internal app sharing, which uploads a bundle without an edit. */
export async function openPlayAppSharingClient(
  packageName: string,
  dependencies: PlayAppSharingSignInDependencies,
): Promise<PlayAppSharingClient> {
  const serviceAccountKey = await loadPlayKey(packageName, dependencies);
  const createAppSharingClient = dependencies.createAppSharingClient ?? createPlayAppSharingClient;

  return createAppSharingClient(serviceAccountKey);
}

async function loadPlayKey(
  packageName: string,
  dependencies: PlayKeyDependencies,
): Promise<string> {
  const loadServiceAccountKey = dependencies.loadServiceAccountKey ?? loadGoogleCredentials;

  return loadServiceAccountKey(packageName);
}
