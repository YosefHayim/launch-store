// A temporary project folder with a settings file, for tests that run a command function.

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

import type { LaunchSettings } from '#src/settings/launch-settings';
import { createLaunchSettingsFileCode } from '#src/settings/settings-file';

export async function createProjectFolder(testContext: TestContext): Promise<string> {
  const projectFolder = await mkdtemp(join(tmpdir(), 'launch-command-'));

  testContext.after(async function removeProjectFolder() {
    await rm(projectFolder, { recursive: true, force: true });
  });

  return projectFolder;
}

export async function saveSettingsFile(
  projectFolder: string,
  settings: LaunchSettings,
): Promise<string> {
  const settingsPath = join(projectFolder, 'launch.config.ts');
  const settingsFileCode = createLaunchSettingsFileCode(settings);

  await writeFile(settingsPath, settingsFileCode);

  return settingsPath;
}
