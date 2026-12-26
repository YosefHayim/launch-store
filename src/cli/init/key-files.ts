import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { buffer } from 'node:stream/consumers';

import { pickErrorMessage } from '#src/unknown-fields';

/** The most a key file may hold. A .p8 key is under 1 KB and a service account key under 3 KB. */
const KEY_FILE_SIZE_LIMIT = 64 * 1024;

/** True for the text of a .p8 file, which starts with the PEM private key line, not a key inside JSON. */
export function isPrivateKeyFile(keyFile: string): boolean {
  return keyFile.trimStart().startsWith('-----BEGIN PRIVATE KEY-----');
}

/** Why the key file at the path cannot be used, or null when it can. */
export async function findKeyFileProblem(
  filePath: string,
  findKeyProblem: (keyFile: string) => string | null,
): Promise<string | null> {
  try {
    await loadCheckedKeyFile(filePath, findKeyProblem);

    return null;
  } catch (error) {
    return pickErrorMessage(error);
  }
}

/**
 * The key file's text after the same checks the prompt ran. The file is loaded and checked
 * again here, since it can change between the prompt and the save.
 */
export async function loadCheckedKeyFile(
  filePath: string,
  findKeyProblem: (keyFile: string) => string | null,
): Promise<string> {
  const keyFile = await loadKeyFile(filePath);

  if (keyFile == null) {
    throw new Error(
      `No readable key file at that path. It must be a file of at most ${KEY_FILE_SIZE_LIMIT / 1024} KB.`,
    );
  }

  const keyProblem = findKeyProblem(keyFile);

  if (keyProblem != null) {
    throw new Error(keyProblem);
  }

  return keyFile;
}

/**
 * The text of a regular file of at most KEY_FILE_SIZE_LIMIT bytes, or null for anything else:
 * a missing path, a folder, a device, a named pipe, an unreadable file, or a bigger file.
 */
async function loadKeyFile(filePath: string): Promise<string | null> {
  try {
    // O_NONBLOCK keeps the open from waiting on a named pipe; the stat check below then refuses it.
    const keyFileHandle = await open(filePath, constants.O_RDONLY | constants.O_NONBLOCK);

    try {
      const keyFileStats = await keyFileHandle.stat();

      if (!keyFileStats.isFile()) {
        return null;
      }

      // end is inclusive, so the stream stops one byte past the limit. That byte shows a file
      // that is too big, even one that grew after the stat check.
      // @see https://nodejs.org/api/fs.html#filehandlecreatereadstreamoptions
      const keyFileBytes = await buffer(
        keyFileHandle.createReadStream({ start: 0, end: KEY_FILE_SIZE_LIMIT, autoClose: false }),
      );

      if (keyFileBytes.length > KEY_FILE_SIZE_LIMIT) {
        return null;
      }

      return keyFileBytes.toString('utf8');
    } finally {
      await keyFileHandle.close();
    }
  } catch {
    return null;
  }
}
