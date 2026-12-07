// The Google Play Data safety form, uploaded from the CSV that Play Console exports.
// Play has no read endpoint for it, so every plan lists the upload; it is safe to repeat.

import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { createAndroidPublisher } from '#src/google-play/play-releases';
import type { LaunchSettings } from '#src/settings/launch-settings';
import { getFileHash, getShortFileHash } from '#src/store-sync/store-images';
import type { StoreAccess, StoreSurface, SurfacePlan } from '#src/store-sync/store-surface';

export interface PlayDataSafetyClient {
  applications: {
    /** @see https://developers.google.com/android-publisher/api-ref/rest/v3/applications/dataSafety */
    dataSafety(safetyLabelsUpdate: {
      packageName: string;
      requestBody: { safetyLabels: string };
    }): Promise<unknown>;
  };
}

export function createPlayDataSafetyClient(serviceAccountKey: string): PlayDataSafetyClient {
  const client = createAndroidPublisher(serviceAccountKey);

  // Adapt the overloaded SDK method to the one call shape this CLI uses.
  return {
    applications: {
      async dataSafety(safetyLabelsUpdate) {
        await client.applications.dataSafety(safetyLabelsUpdate);
      },
    },
  };
}

export const playDataSafetySurface: StoreSurface = {
  name: 'dataSafety',
  store: 'google',
  planChanges: planPlayDataSafety,
};

async function planPlayDataSafety(
  settings: LaunchSettings,
  storeAccess: StoreAccess,
): Promise<SurfacePlan | null> {
  const androidApp = settings.android;
  const hasNoAndroidApp = androidApp == null;

  if (hasNoAndroidApp) {
    return null;
  }

  const dataSafetyPath = androidApp.dataSafety;
  const hasNoDataSafety = dataSafetyPath == null;

  if (hasNoDataSafety) {
    return null;
  }

  const csvPath = resolve(settings.projectPath, dataSafetyPath);
  // Hashing reads the file, so a missing CSV fails the plan, not the upload.
  const csvHash = await getFileHash(csvPath);
  const packageName = androidApp.packageName;

  async function applyChanges(): Promise<void> {
    const safetyLabels = await readFile(csvPath, 'utf8');
    const client = await storeAccess.getPlayDataSafetyClient(packageName);

    await client.applications.dataSafety({ packageName, requestBody: { safetyLabels } });
  }

  return {
    surface: playDataSafetySurface.name,
    store: playDataSafetySurface.store,
    changes: [{ field: 'dataSafety', live: null, planned: getShortFileHash(csvHash) }],
    manualBlockers: [],
    applyChanges,
  };
}
