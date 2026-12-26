import { access } from 'node:fs/promises';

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
