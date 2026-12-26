import type { AppleReleaseClient } from '#src/apple/client';
import type { SigningAssets, SigningDependencies } from '#src/apple/signing';
import { childProcessRunner } from '#src/command-runner';
import { macosKeychainRunner } from '#src/keychain';
import { loadLaunchHistory, saveLaunchHistory } from '#src/release/launch-history';
import type { LaunchSettings } from '#src/settings/launch-settings';
import { createStoreAccess } from '#src/store-sync/store-surface';
import type { CredentialsCommandRequest } from '#src/cli/credentials/task';

export function getAppleClient(
  credentialsCommand: CredentialsCommandRequest,
): Promise<AppleReleaseClient> {
  const storeAccess = credentialsCommand.dependencies?.storeAccess ?? createStoreAccess();

  return storeAccess.getAppleClient();
}

export function createSigningDependencies(
  credentialsCommand: CredentialsCommandRequest,
): SigningDependencies {
  const dependencies = credentialsCommand.dependencies ?? {};
  const signingDependencies: SigningDependencies = {
    runner: dependencies.runner ?? childProcessRunner,
    secrets: dependencies.secrets ?? macosKeychainRunner,
  };
  const homeDirectory = dependencies.homeDirectory;

  if (homeDirectory != null) {
    signingDependencies.homeDirectory = homeDirectory;
  }

  return signingDependencies;
}

/** Saves the signing in .launch, where launch upload looks for it. */
export async function saveIosSigning(
  settings: LaunchSettings,
  signing: SigningAssets,
): Promise<void> {
  const launchHistory = await loadLaunchHistory(settings.projectPath);

  await saveLaunchHistory(settings.projectPath, {
    ...launchHistory,
    signing: { ...launchHistory.signing, ios: signing },
  });
}

export function describeSigning(signing: SigningAssets): string[] {
  return [
    `Certificate ${signing.certificateName} (${signing.certificateId})`,
    `Profile ${signing.profileName}`,
    `Team ${signing.teamId}`,
  ];
}

/** One line from the parts Apple returned, skipping the ones it left out. */
export function joinKnownParts(parts: (string | null)[]): string {
  const knownParts = parts.filter(function isKnownPart(part) {
    return part != null;
  });

  return knownParts.join(' · ');
}
