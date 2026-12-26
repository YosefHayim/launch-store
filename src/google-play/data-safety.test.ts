import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { playDataSafetySurface, type PlayDataSafetyClient } from '#src/google-play/data-safety';
import type { AndroidAppSettings } from '#src/settings/android-app';
import type { LaunchSettings } from '#src/settings/launch-settings';
import { createFakeStoreAccess } from '#src/store-sync/store-access.fake';
import { getShortFileHash } from '#src/store-sync/store-images';

const SAFETY_LABELS_CSV = 'Question ID,Response ID,Response value\nPSL_DATA_COLLECTION,,false\n';

function createDataSafetySettings(projectPath: string, dataSafety?: string): LaunchSettings {
  const androidApp: AndroidAppSettings = {
    name: 'Demo',
    packageName: 'com.demo.app',
    version: '1.0.0',
    versionCode: 7,
    track: 'internal',
    projectPath: '.',
  };
  const hasDataSafety = dataSafety != null;

  if (hasDataSafety) {
    androidApp.dataSafety = dataSafety;
  }

  return { name: 'Demo', projectPath, android: androidApp };
}

test('Play data safety is skipped when the settings declare no CSV', async function skipped(): Promise<void> {
  const surfacePlan = await playDataSafetySurface.planChanges(
    createDataSafetySettings('.'),
    createFakeStoreAccess(),
  );

  assert.equal(surfacePlan, null);
});

test('Play data safety plans and uploads the CSV contents', async function upload(): Promise<void> {
  const projectPath = await mkdtemp(join(tmpdir(), 'launch-play-data-safety-'));

  try {
    await writeFile(join(projectPath, 'data-safety.csv'), SAFETY_LABELS_CSV);

    const uploads: { packageName: string; safetyLabels: string }[] = [];
    const playDataSafetyClient: PlayDataSafetyClient = {
      applications: {
        async dataSafety(safetyLabelsUpdate) {
          uploads.push({
            packageName: safetyLabelsUpdate.packageName,
            safetyLabels: safetyLabelsUpdate.requestBody.safetyLabels,
          });

          return {};
        },
      },
    };
    const surfacePlan = await playDataSafetySurface.planChanges(
      createDataSafetySettings(projectPath, 'data-safety.csv'),
      createFakeStoreAccess({ playDataSafetyClient }),
    );
    const csvHash = createHash('sha256').update(SAFETY_LABELS_CSV).digest('hex');

    assert.deepEqual(surfacePlan?.changes, [
      { field: 'dataSafety', live: null, planned: getShortFileHash(csvHash) },
    ]);
    assert.deepEqual(uploads, []);

    await surfacePlan?.applyChanges();

    assert.deepEqual(uploads, [{ packageName: 'com.demo.app', safetyLabels: SAFETY_LABELS_CSV }]);
  } finally {
    await rm(projectPath, { recursive: true, force: true });
  }
});

test('Play data safety fails the plan when the CSV is missing', async function missingCsv(): Promise<void> {
  const projectPath = await mkdtemp(join(tmpdir(), 'launch-play-data-safety-'));

  try {
    await assert.rejects(
      function planMissingCsv() {
        return playDataSafetySurface.planChanges(
          createDataSafetySettings(projectPath, 'missing.csv'),
          createFakeStoreAccess(),
        );
      },
      { code: 'ENOENT' },
    );
  } finally {
    await rm(projectPath, { recursive: true, force: true });
  }
});
