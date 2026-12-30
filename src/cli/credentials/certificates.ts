import {
  listSigningCertificates,
  revokeSigningCertificate,
  type SigningCertificate,
} from '#src/apple/signing/credentials';
import { ensureSigning } from '#src/apple/signing/signing-assets';
import { confirmChange } from '#src/confirm-change';
import {
  loadLaunchHistory,
  rememberIosSigning,
  saveLaunchHistory,
} from '#src/release/launch-history';
import {
  loadLaunchSettings,
  requireIosApp,
  type LaunchSettings,
} from '#src/settings/launch-settings';
import type { CommandReport } from '#src/cli/command-report';
import type { CredentialsCommandRequest, CredentialsTask } from '#src/cli/credentials/task';
import {
  getAppleClient,
  createSigningDependencies,
  describeSigning,
  joinKnownParts,
} from '#src/cli/credentials/signing';

export async function runCertificatesTask(
  credentialsCommand: CredentialsCommandRequest,
  certificatesTask: Extract<CredentialsTask, { kind: 'certificates' }>,
): Promise<CommandReport> {
  const client = await getAppleClient(credentialsCommand);

  switch (certificatesTask.action) {
    case 'list': {
      const certificates = await listSigningCertificates(client);

      return {
        agentFields: { certificates },
        noteTitle: `${certificates.length} certificates`,
        noteLines: certificates.map(describeSigningCertificate),
        closingLine: 'Read only.',
      };
    }
    case 'create': {
      const settings = await loadLaunchSettings(credentialsCommand.settingsPath);
      const iosApp = requireIosApp(settings);

      await confirmChange(
        { yes: credentialsCommand.yes, confirmation: credentialsCommand.ui },
        `Create a new Apple distribution certificate and App Store profile for ${iosApp.bundleId}?`,
      );

      const signing = await ensureSigning({
        client,
        signingTarget: { appName: iosApp.name, bundleId: iosApp.bundleId },
        dependencies: createSigningDependencies(credentialsCommand),
      });

      await rememberIosSigning(settings.projectPath, signing);

      return {
        agentFields: { signing },
        noteTitle: 'Signing',
        noteLines: describeSigning(signing),
        closingLine: 'Saved in .launch. The next launch upload signs with it.',
      };
    }
    case 'revoke': {
      const certificateId = certificatesTask.certificateId;
      // Loaded first, so a missing launch.config fails before anything is revoked.
      const settings = await loadLaunchSettings(credentialsCommand.settingsPath);

      await confirmChange(
        { yes: credentialsCommand.yes, confirmation: credentialsCommand.ui },
        `Revoke certificate ${certificateId} in the Apple Developer account?`,
      );
      await revokeSigningCertificate(client, certificateId);
      await forgetRevokedCertificate(settings, certificateId);

      return {
        agentFields: { revokedCertificateId: certificateId },
        noteTitle: null,
        noteLines: [],
        closingLine: `Revoked certificate ${certificateId}.`,
      };
    }
  }
}

/** Drops the saved signing when it used the revoked certificate, so launch upload makes a new one. */
async function forgetRevokedCertificate(
  settings: LaunchSettings,
  certificateId: string,
): Promise<void> {
  const launchHistory = await loadLaunchHistory(settings.projectPath);
  const savedSigning = launchHistory.signing?.ios;

  if (savedSigning?.certificateId == certificateId) {
    await saveLaunchHistory(settings.projectPath, { ...launchHistory, signing: {} });
  }
}

function describeSigningCertificate(certificate: SigningCertificate): string {
  return joinKnownParts([
    certificate.displayName,
    certificate.certificateType,
    certificate.id,
    certificate.expirationDate,
  ]);
}
