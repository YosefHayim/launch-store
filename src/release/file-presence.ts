import { access, readdir } from 'node:fs/promises';
import { join } from 'node:path';

/** The path of the file, or the .app folder, that the build left in the folder. */
export async function requireBuiltFile(
  buildFolder: string,
  extension: '.ipa' | '.app' | '.aab',
): Promise<string> {
  const builtNames = await readdir(buildFolder);
  const builtName = builtNames.find(function hasExtension(name) {
    return name.endsWith(extension);
  });

  if (builtName == null) {
    throw new Error(`The build finished, but no ${extension} was found in ${buildFolder}.`);
  }

  return join(buildFolder, builtName);
}

export async function isPresent(path: string): Promise<boolean> {
  try {
    await access(path);
  } catch (error) {
    const isMissingFile = error instanceof Error && 'code' in error && error.code == 'ENOENT';

    if (isMissingFile) {
      return false;
    }

    throw error;
  }

  return true;
}
