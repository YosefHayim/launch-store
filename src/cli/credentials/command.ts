// launch credentials manages the signing pieces outside an upload: Apple distribution
// certificates, App Store profiles, test devices, and the Play upload keystore.
// Every change asks first; passwords and private keys never reach the output.

import { type CommandReport, runReportedCommand } from '#src/cli/command-report';
import type { CredentialsCommandRequest } from '#src/cli/credentials/task';
import { runCertificatesTask } from '#src/cli/credentials/certificates';
import { runProfilesTask } from '#src/cli/credentials/profiles';
import { runDevicesTask } from '#src/cli/credentials/devices';
import { runKeystoreTask } from '#src/cli/credentials/keystore';

export function runCredentialsCommand(
  credentialsCommand: CredentialsCommandRequest,
): Promise<void> {
  return runReportedCommand('credentials', credentialsCommand, runCredentialsTask);
}

function runCredentialsTask(credentialsCommand: CredentialsCommandRequest): Promise<CommandReport> {
  const credentialsTask = credentialsCommand.credentialsTask;

  credentialsCommand.ui.intro('launch credentials');

  switch (credentialsTask.kind) {
    case 'certificates':
      return runCertificatesTask(credentialsCommand, credentialsTask);
    case 'profiles':
      return runProfilesTask(credentialsCommand, credentialsTask);
    case 'devices':
      return runDevicesTask(credentialsCommand, credentialsTask);
    case 'keystore':
      return runKeystoreTask(credentialsCommand, credentialsTask);
  }
}
