import {
  deleteProvisioningProfile,
  listProvisioningProfiles,
  type ProvisioningProfile,
} from '#src/apple/signing/credentials';
import { createAppStoreProfile, type SigningAssets } from '#src/apple/signing/signing-assets';
import { confirmChange } from '#src/confirm-change';
import { loadLaunchHistory, rememberIosSigning } from '#src/release/launch-history';
import { loadLaunchSettings, requireIosApp } from '#src/settings/launch-settings';
import type { CommandReport } from '#src/cli/command-report';
import type { CredentialsCommandRequest, CredentialsTask } from '#src/cli/credentials/task';
import {
  getAppleClient,
  createSigningDependencies,
  describeSigning,
  joinKnownParts,
} from '#src/cli/credentials/signing';

export async function runProfilesTask(
  credentialsCommand: CredentialsCommandRequest,
  profilesTask: Extract<CredentialsTask, { kind: 'profiles' }>,
): Promise<CommandReport> {
  const client = await getAppleClient(credentialsCommand);

  switch (profilesTask.action) {
    case 'list': {
      const profiles = await listProvisioningProfiles(client);

      return {
        agentFields: { profiles },
        noteTitle: `${profiles.length} profiles`,
        noteLines: profiles.map(describeProvisioningProfile),
        closingLine: 'Read only.',
      };
    }
    case 'create': {
      const settings = await loadLaunchSettings(credentialsCommand.settingsPath);
      const iosApp = requireIosApp(settings);
      const launchHistory = await loadLaunchHistory(settings.projectPath);
      const savedSigning = launchHistory.signing?.ios;

      if (savedSigning == null) {
        throw new Error(
          'No saved signing in .launch. Run launch credentials certificates create or launch upload first.',
        );
      }

      await confirmChange(
        { yes: credentialsCommand.yes, confirmation: credentialsCommand.ui },
        `Create a new App Store profile for ${iosApp.bundleId} with certificate ${savedSigning.certificateId}?`,
      );

      const appStoreProfile = await createAppStoreProfile(
        client,
        {
          appName: iosApp.name,
          bundleId: iosApp.bundleId,
          bundleIdId: savedSigning.bundleIdId,
          certificateId: savedSigning.certificateId,
        },
        createSigningDependencies(credentialsCommand),
      );
      const signing: SigningAssets = {
        ...savedSigning,
        profileName: appStoreProfile.profileName,
        teamId: appStoreProfile.teamId,
      };

      await rememberIosSigning(settings.projectPath, signing);

      return {
        agentFields: { signing },
        noteTitle: 'Signing',
        noteLines: describeSigning(signing),
        closingLine: 'Saved in .launch. The next launch upload signs with it.',
      };
    }
    case 'delete': {
      const profileId = profilesTask.profileId;

      await confirmChange(
        { yes: credentialsCommand.yes, confirmation: credentialsCommand.ui },
        `Delete profile ${profileId} in the Apple Developer account?`,
      );
      await deleteProvisioningProfile(client, profileId);

      return {
        agentFields: { deletedProfileId: profileId },
        noteTitle: null,
        noteLines: [],
        closingLine: `Deleted profile ${profileId}.`,
      };
    }
  }
}

function describeProvisioningProfile(profile: ProvisioningProfile): string {
  return joinKnownParts([
    profile.name,
    profile.profileType,
    profile.profileState,
    profile.id,
    profile.expirationDate,
  ]);
}
