// launch credentials manages the signing pieces outside an upload: Apple distribution
// certificates, App Store profiles, test devices, and the Play upload keystore.
// Every change asks first; passwords and private keys never reach the output.

import { printAgentReport } from '#src/cli/ui';
import type { CredentialsCommandRequest, CredentialsReport } from '#src/cli/credentials/task';
import { runCertificatesTask } from '#src/cli/credentials/certificates';
import { runProfilesTask } from '#src/cli/credentials/profiles';
import { runDevicesTask } from '#src/cli/credentials/devices';
import { runKeystoreTask } from '#src/cli/credentials/keystore';

export async function runCredentialsCommand(
  credentialsCommand: CredentialsCommandRequest,
): Promise<void> {
  const out = credentialsCommand.out ?? console.log;
  const isAgentReportRequested = credentialsCommand.isAgentReportRequested == true;

  if (!isAgentReportRequested) {
    credentialsCommand.ui.intro('launch credentials');
  }

  const credentialsReport = await runCredentialsTask(credentialsCommand);

  if (isAgentReportRequested) {
    printAgentReport(out, 'credentials', credentialsReport.agentFields);

    return;
  }

  if (credentialsReport.noteLines.length > 0) {
    credentialsCommand.ui.note(
      credentialsReport.noteLines.join('\n'),
      credentialsReport.noteTitle ?? undefined,
    );
  }

  credentialsCommand.ui.outro(credentialsReport.closingLine);
}

function runCredentialsTask(
  credentialsCommand: CredentialsCommandRequest,
): Promise<CredentialsReport> {
  const credentialsTask = credentialsCommand.credentialsTask;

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
