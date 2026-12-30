import { readFile } from 'node:fs/promises';

import { childProcessRunner, type CommandRunner } from '#src/command-runner';
import { confirmChange } from '#src/confirm-change';
import {
  loadUploadKeystore,
  pairKeystoreWithEnvironmentPasswords,
  saveUploadKeystore,
  type FoundUploadKeystore,
} from '#src/saved-upload-keystore';
import { macosKeychainRunner } from '#src/keychain';
import {
  createUploadKeystore,
  getUploadCertificateFingerprint,
} from '#src/release/upload-keystore';
import { loadLaunchSettings, requireAndroidApp } from '#src/settings/launch-settings';
import type { CommandReport } from '#src/cli/command-report';
import type { CredentialsCommandRequest, CredentialsTask } from '#src/cli/credentials/task';

/** The upload keystore as status shows it: where it is and its certificate, no passwords. */
interface UploadKeystoreStatus {
  storedIn: FoundUploadKeystore['storedIn'];
  keyAlias: string;
  sha256Fingerprint: string;
}

export async function runKeystoreTask(
  credentialsCommand: CredentialsCommandRequest,
  keystoreTask: Extract<CredentialsTask, { kind: 'keystore' }>,
): Promise<CommandReport> {
  const settings = await loadLaunchSettings(credentialsCommand.settingsPath);
  const packageName = requireAndroidApp(settings).packageName;
  const secrets = credentialsCommand.dependencies?.secrets ?? macosKeychainRunner;
  const runner = credentialsCommand.dependencies?.runner ?? childProcessRunner;
  const environment = credentialsCommand.dependencies?.environment ?? process.env;
  const foundKeystore = await loadUploadKeystore(packageName, secrets, environment);

  switch (keystoreTask.action) {
    case 'status': {
      if (foundKeystore == null) {
        return {
          agentFields: { uploadKeystore: null },
          noteTitle: null,
          noteLines: [],
          closingLine: `No upload keystore for ${packageName}. Gradle signs with the project's own setup.`,
        };
      }

      const uploadKeystore = await getUploadKeystoreStatus(foundKeystore, runner);

      return {
        agentFields: { uploadKeystore },
        noteTitle: 'Upload keystore',
        noteLines: describeUploadKeystoreStatus(uploadKeystore),
        closingLine: 'Read only.',
      };
    }
    case 'create': {
      requireNoUploadKeystore(packageName, foundKeystore);
      await confirmChange(
        { yes: credentialsCommand.yes, confirmation: credentialsCommand.ui },
        `Create a new Play upload keystore for ${packageName} and save it in the keychain?`,
      );

      const createdKeystore = await createUploadKeystore(settings.name, runner);

      await saveUploadKeystore(packageName, createdKeystore, secrets);

      const uploadKeystore: UploadKeystoreStatus = {
        storedIn: 'keychain',
        keyAlias: createdKeystore.keyAlias,
        sha256Fingerprint: await getUploadCertificateFingerprint(createdKeystore, runner),
      };

      return reportSavedUploadKeystore(
        uploadKeystore,
        'Saved in the keychain. Register this certificate as the upload key in Play Console before the first upload.',
      );
    }
    case 'import': {
      requireNoUploadKeystore(packageName, foundKeystore);

      const keystoreFile = await readFile(keystoreTask.keystorePath);
      const importedKeystore = pairKeystoreWithEnvironmentPasswords(
        keystoreFile.toString('base64'),
        environment,
      );
      // keytool fails here on a wrong password or alias, before anything is saved.
      const sha256Fingerprint = await getUploadCertificateFingerprint(importedKeystore, runner);

      await confirmChange(
        { yes: credentialsCommand.yes, confirmation: credentialsCommand.ui },
        `Save ${keystoreTask.keystorePath} as the Play upload keystore for ${packageName} in the keychain?`,
      );
      await saveUploadKeystore(packageName, importedKeystore, secrets);

      return reportSavedUploadKeystore(
        { storedIn: 'keychain', keyAlias: importedKeystore.keyAlias, sha256Fingerprint },
        'Saved in the keychain. launch upload and launch share sign with it.',
      );
    }
  }
}

function reportSavedUploadKeystore(
  uploadKeystore: UploadKeystoreStatus,
  closingLine: string,
): CommandReport {
  return {
    agentFields: { uploadKeystore },
    noteTitle: 'Upload keystore',
    noteLines: describeUploadKeystoreStatus(uploadKeystore),
    closingLine,
  };
}

/** Replacing an upload key needs a reset request in Play Console, so a second one is refused. */
function requireNoUploadKeystore(
  packageName: string,
  foundKeystore: FoundUploadKeystore | null,
): void {
  if (foundKeystore != null) {
    throw new Error(
      `An upload keystore for ${packageName} is already in the ${foundKeystore.storedIn}. Replacing it needs an upload key reset in Play Console.`,
    );
  }
}

async function getUploadKeystoreStatus(
  foundKeystore: FoundUploadKeystore,
  runner: CommandRunner,
): Promise<UploadKeystoreStatus> {
  return {
    storedIn: foundKeystore.storedIn,
    keyAlias: foundKeystore.uploadKeystore.keyAlias,
    sha256Fingerprint: await getUploadCertificateFingerprint(foundKeystore.uploadKeystore, runner),
  };
}

function describeUploadKeystoreStatus(uploadKeystore: UploadKeystoreStatus): string[] {
  return [
    `Stored in the ${uploadKeystore.storedIn}`,
    `Key alias ${uploadKeystore.keyAlias}`,
    `SHA-256 ${uploadKeystore.sha256Fingerprint}`,
  ];
}
