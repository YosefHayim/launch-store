// A keychain in memory for tests. It answers the same `/usr/bin/security` commands the macOS
// keychain does, including saves sent on stdin through `security -i`.

import type { KeychainRunner } from '#src/keychain';
import { KEYCHAIN_SERVICE, SECURITY_TOOL_PATH } from '#src/keychain';

export interface MemoryKeychain {
  keychainRunner: KeychainRunner;
  /** Each account with the text `security` holds for it, still base64-encoded. */
  storedSecrets: Map<string, string>;
  /** Every argument list a command received, so a test can check no secret was in one. */
  sentArgumentLists: string[][];
}

// Matches one save line: add-generic-password -s <service> -a <account> -w <secret> -U
const saveCommandPattern = /^add-generic-password -s (\S+) -a (\S+) -w (\S+) -U$/;

export function createMemoryKeychain(): MemoryKeychain {
  const storedSecrets = new Map<string, string>();
  const sentArgumentLists: string[][] = [];
  const keychainRunner: KeychainRunner = {
    async run(command, commandArguments, runSettings) {
      sentArgumentLists.push([...commandArguments]);

      const isSecurityTool = command == SECURITY_TOOL_PATH;

      if (!isSecurityTool) {
        throw new Error(
          `The keychain must be reached through ${SECURITY_TOOL_PATH}, not ${command}.`,
        );
      }

      const [securityAction] = commandArguments;

      switch (securityAction) {
        case '-i': {
          saveFromStdin(runSettings?.stdin ?? null);

          return { stdout: '', stderr: '' };
        }
        case 'find-generic-password': {
          const storedSecret = storedSecrets.get(pickAccount(commandArguments));
          const hasStoredSecret = storedSecret != null;

          if (!hasStoredSecret) {
            throw createMissingSecretError();
          }

          return { stdout: `${storedSecret}\n`, stderr: '' };
        }
        case 'delete-generic-password': {
          const wasDeleted = storedSecrets.delete(pickAccount(commandArguments));

          if (!wasDeleted) {
            throw createMissingSecretError();
          }

          return { stdout: '', stderr: '' };
        }
        default:
          throw new Error(`The memory keychain does not know security ${String(securityAction)}.`);
      }
    },
  };

  function saveFromStdin(stdinLines: string | null): void {
    const hasStdinLines = stdinLines != null;

    if (!hasStdinLines) {
      throw new Error('security -i needs its commands on stdin.');
    }

    const saveCommandParts = saveCommandPattern.exec(stdinLines.trimEnd());
    const isSaveCommand = saveCommandParts != null;

    if (!isSaveCommand) {
      throw new Error(`The memory keychain cannot run: ${stdinLines}`);
    }

    const [, service, account, storedSecret] = saveCommandParts;
    const isLaunchService = service == KEYCHAIN_SERVICE;

    if (!isLaunchService) {
      throw new Error(`The memory keychain only stores the ${KEYCHAIN_SERVICE} service.`);
    }

    storedSecrets.set(String(account), String(storedSecret));
  }

  return { keychainRunner, storedSecrets, sentArgumentLists };
}

function pickAccount(commandArguments: readonly string[]): string {
  // The account name follows the -a flag name.
  const account = commandArguments[commandArguments.indexOf('-a') + 1];
  const hasAccount = account != null;

  if (!hasAccount) {
    throw new Error('The security command has no -a account.');
  }

  return account;
}

function createMissingSecretError(): Error {
  return Object.assign(new Error('The specified item could not be found in the keychain.'), {
    exitCode: 44,
  });
}
