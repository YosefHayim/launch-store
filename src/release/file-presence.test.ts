import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { requireBuiltFile } from '#src/release/file-presence';

test('a build that made no file of the asked kind fails and names the folder', async function missingBuiltFile(testContext): Promise<void> {
  const buildFolder = await mkdtemp(join(tmpdir(), 'launch-built-file-'));

  testContext.after(function removeBuildFolder() {
    return rm(buildFolder, { recursive: true, force: true });
  });
  await writeFile(join(buildFolder, 'ExportOptions.plist'), 'plist');

  await assert.rejects(requireBuiltFile(buildFolder, '.ipa'), {
    message: `The build finished, but no .ipa was found in ${buildFolder}.`,
  });
});
