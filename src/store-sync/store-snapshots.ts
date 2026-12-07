// launch sync saves what the stores hold before it writes, so launch snapshot can show
// the difference and put it back. Each snapshot is one file in .launch/snapshots.

import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { parseLaunchSettings, type LaunchSettings } from '#src/settings/launch-settings';
import type {
  CapturedStoreSettings,
  StoreAccess,
  StoreName,
  StoreSurface,
  SurfacePlan,
} from '#src/store-sync/store-surface';
import { planLaunch } from '#src/store-sync/store-sync';
import {
  parseDocument,
  pickErrorMessage,
  pickFields,
  requireChoice,
  requireFields,
  requireString,
} from '#src/unknown-fields';

const SNAPSHOT_FOLDER = ['.launch', 'snapshots'] as const;

const STORE_NAMES: readonly StoreName[] = ['apple', 'google'];

// A snapshot ID is an ISO time with ":" and "." swapped for "-", such as 2026-12-07T10-55-31-751Z.
const SNAPSHOT_ID_PATTERN = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}-[0-9]{2}-[0-9]{2}-[0-9]{3}Z$/;

/** One surface of one store, such as apple storeListing. */
export interface SurfaceIdentity {
  store: StoreName;
  surface: string;
}

/** What a snapshot covers: the surfaces it saved and the ones restored by hand. */
export interface StoreSnapshotSummary {
  id: string;
  createdAt: string;
  capturedSurfaces: SurfaceIdentity[];
  uncapturedSurfaces: SurfaceIdentity[];
}

interface StoreSnapshot extends StoreSnapshotSummary {
  capturedSettings: CapturedStoreSettings;
}

/** The sync that puts a snapshot back, and the steps launch cannot do. */
export interface SnapshotRestorePlan {
  snapshot: StoreSnapshotSummary;
  surfacePlans: SurfacePlan[];
  manualSteps: string[];
}

/** The store and surface list a snapshot reads from. */
export interface SnapshotStores {
  storeAccess: StoreAccess;
  surfaces: readonly StoreSurface[];
}

/** Reads the live store state of every surface about to change and saves it to a file. */
export async function saveStoreSnapshot(
  settings: LaunchSettings,
  approvedPlans: readonly SurfacePlan[],
  snapshotStores: SnapshotStores,
  createdAt: Date = new Date(),
): Promise<StoreSnapshotSummary> {
  const filteringChangingSurfaces = snapshotStores.surfaces.filter(
    function isAboutToChange(surface) {
      return approvedPlans.some(function isSameSurface(surfacePlan) {
        return surfacePlan.store == surface.store && surfacePlan.surface == surface.name;
      });
    },
  );
  const capturedParts = await Promise.all(
    filteringChangingSurfaces.map(function captureSurface(surface) {
      return surface.captureLiveSettings?.(settings, snapshotStores.storeAccess) ?? null;
    }),
  );
  const snapshot: StoreSnapshot = {
    id: createdAt.toISOString().replaceAll(':', '-').replaceAll('.', '-'),
    createdAt: createdAt.toISOString(),
    capturedSurfaces: [],
    uncapturedSurfaces: [],
    capturedSettings: {},
  };

  for (const [surfaceIndex, surface] of filteringChangingSurfaces.entries()) {
    const capturedPart = capturedParts[surfaceIndex];
    const surfaceIdentity = { store: surface.store, surface: surface.name };
    const isUncaptured = capturedPart == null;

    if (isUncaptured) {
      snapshot.uncapturedSurfaces.push(surfaceIdentity);

      continue;
    }

    snapshot.capturedSurfaces.push(surfaceIdentity);
    snapshot.capturedSettings = mergeCapturedSettings(snapshot.capturedSettings, capturedPart);
  }

  const snapshotFolder = resolve(settings.projectPath, ...SNAPSHOT_FOLDER);

  await mkdir(snapshotFolder, { recursive: true });
  // wx refuses to replace a snapshot saved in the same millisecond.
  await writeFile(
    resolve(snapshotFolder, `${snapshot.id}.json`),
    `${JSON.stringify(snapshot, null, 2)}\n`,
    { flag: 'wx' },
  );

  return pickSnapshotSummary(snapshot);
}

/** Lists saved snapshots, oldest first. A project without snapshots has none. */
export async function listStoreSnapshots(projectPath: string): Promise<StoreSnapshotSummary[]> {
  const snapshotFolder = resolve(projectPath, ...SNAPSHOT_FOLDER);
  let fileNames: string[];

  try {
    fileNames = await readdir(snapshotFolder);
  } catch (error) {
    const isMissingFolder = error instanceof Error && 'code' in error && error.code == 'ENOENT';

    if (isMissingFolder) {
      return [];
    }

    throw error;
  }

  const filteringSnapshotIds = fileNames
    .filter(function isSnapshotFile(fileName) {
      return fileName.endsWith('.json');
    })
    .map(function pickSnapshotId(fileName) {
      return fileName.slice(0, -'.json'.length);
    })
    .filter(function isSnapshotId(snapshotId) {
      return SNAPSHOT_ID_PATTERN.test(snapshotId);
    })
    .sort();
  const snapshotFields = await Promise.all(
    filteringSnapshotIds.map(function loadSnapshotFields(snapshotId) {
      return loadSnapshotFile(projectPath, snapshotId);
    }),
  );

  return snapshotFields.map(parseSnapshotSummary);
}

/**
 * Plans the sync that puts the saved store state back. Read-only: the caller
 * approves and applies it. Store items added after the snapshot become manual
 * steps, since launch never deletes them.
 */
export async function planSnapshotRestore(
  settings: LaunchSettings,
  snapshotId: string,
  snapshotStores: SnapshotStores,
): Promise<SnapshotRestorePlan> {
  const snapshotFields = await loadSnapshotFile(settings.projectPath, snapshotId);
  const snapshot = parseSnapshotSummary(snapshotFields);
  const savedSettings = requireFields(snapshotFields['capturedSettings'], 'capturedSettings');
  const restoredSettings = parseLaunchSettings({
    ...settings,
    ios: mergeSavedPlatform(settings.ios, savedSettings['ios']),
    android: mergeSavedPlatform(settings.android, savedSettings['android']),
  });
  const filteringRestoredSurfaces = snapshotStores.surfaces.filter(
    function isCapturedSurface(surface) {
      return snapshot.capturedSurfaces.some(function isSameSurface(capturedSurface) {
        return capturedSurface.store == surface.store && capturedSurface.surface == surface.name;
      });
    },
  );
  const [surfacePlans, liveParts] = await Promise.all([
    planLaunch(restoredSettings, {
      storeAccess: snapshotStores.storeAccess,
      surfaces: filteringRestoredSurfaces,
    }),
    Promise.all(
      filteringRestoredSurfaces.map(function captureSurface(surface) {
        return surface.captureLiveSettings?.(restoredSettings, snapshotStores.storeAccess) ?? null;
      }),
    ),
  ]);
  let liveSettings: CapturedStoreSettings = {};

  for (const livePart of liveParts) {
    const hasLivePart = livePart != null;

    if (hasLivePart) {
      liveSettings = mergeCapturedSettings(liveSettings, livePart);
    }
  }

  const uncapturedSteps = snapshot.uncapturedSurfaces.map(
    function describeUncapturedSurface(uncapturedSurface) {
      return `Restore ${uncapturedSurface.store} ${uncapturedSurface.surface} by hand: launch does not save it in snapshots.`;
    },
  );
  const addedPaths = listPathsAddedSince(savedSettings, liveSettings, '');
  const addedSteps = addedPaths.map(function describeAddedPath(addedPath) {
    return `${addedPath} did not exist at the snapshot. launch never deletes or clears store items; remove it in the store console.`;
  });

  return { snapshot, surfacePlans, manualSteps: [...uncapturedSteps, ...addedSteps] };
}

export function mergeCapturedSettings(
  mergedSettings: CapturedStoreSettings,
  capturedPart: CapturedStoreSettings,
): CapturedStoreSettings {
  const capturedSettings: CapturedStoreSettings = {};
  const hasIos = mergedSettings.ios != null || capturedPart.ios != null;

  if (hasIos) {
    capturedSettings.ios = { ...mergedSettings.ios, ...capturedPart.ios };
  }

  const hasAndroid = mergedSettings.android != null || capturedPart.android != null;

  if (hasAndroid) {
    capturedSettings.android = { ...mergedSettings.android, ...capturedPart.android };
  }

  return capturedSettings;
}

/** The saved store fields win over the settings file; parseLaunchSettings checks the merge. */
export function mergeSavedPlatform(
  platformSettings: object | undefined,
  savedPlatform: unknown,
): object | undefined {
  const savedFields = pickFields(savedPlatform);
  const hasNoSavedFields = savedFields == null;

  if (hasNoSavedFields) {
    return platformSettings;
  }

  return { ...platformSettings, ...savedFields };
}

/** Object paths that exist in the live store but not in the saved snapshot. Lists are compared whole. */
function listPathsAddedSince(saved: unknown, live: unknown, path: string): string[] {
  const liveFields = pickFields(live);
  const hasNoLiveFields = liveFields == null;

  if (hasNoLiveFields) {
    return [];
  }

  const savedFields = pickFields(saved);
  const hasNoSavedFields = savedFields == null;

  if (hasNoSavedFields) {
    return [path];
  }

  return Object.entries(liveFields).flatMap(function listAddedPaths([fieldName, liveField]) {
    let fieldPath = fieldName;
    const hasParentPath = path != '';

    if (hasParentPath) {
      fieldPath = `${path}.${fieldName}`;
    }

    const isAddedField = savedFields[fieldName] == null;

    if (isAddedField) {
      return [fieldPath];
    }

    return listPathsAddedSince(savedFields[fieldName], liveField, fieldPath);
  });
}

async function loadSnapshotFile(
  projectPath: string,
  snapshotId: string,
): Promise<Record<string, unknown>> {
  // The ID becomes a file name, so only the ID shape launch writes is allowed.
  const isSnapshotId = SNAPSHOT_ID_PATTERN.test(snapshotId);

  if (!isSnapshotId) {
    throw new Error(`${snapshotId} is not a snapshot ID. List them with launch snapshot list.`);
  }

  const snapshotPath = resolve(projectPath, ...SNAPSHOT_FOLDER, `${snapshotId}.json`);
  let snapshotFile: string;

  try {
    snapshotFile = await readFile(snapshotPath, 'utf8');
  } catch (error) {
    throw new Error(`Could not read snapshot ${snapshotId}: ${pickErrorMessage(error)}`);
  }

  return requireFields(parseDocument(snapshotFile, snapshotPath), snapshotPath);
}

function parseSnapshotSummary(snapshotFields: Record<string, unknown>): StoreSnapshotSummary {
  return {
    id: requireString(snapshotFields, 'id', 'snapshot id'),
    createdAt: requireString(snapshotFields, 'createdAt', 'snapshot createdAt'),
    capturedSurfaces: parseSurfaceIdentities(
      snapshotFields['capturedSurfaces'],
      'capturedSurfaces',
    ),
    uncapturedSurfaces: parseSurfaceIdentities(
      snapshotFields['uncapturedSurfaces'],
      'uncapturedSurfaces',
    ),
  };
}

function parseSurfaceIdentities(candidate: unknown, label: string): SurfaceIdentity[] {
  const isList = Array.isArray(candidate);

  if (!isList) {
    throw new Error(`${label} must be a list.`);
  }

  return candidate.map(function parseSurfaceIdentity(identityCandidate: unknown) {
    const identityFields = requireFields(identityCandidate, label);

    return {
      store: requireChoice(identityFields['store'], STORE_NAMES, `${label} store`),
      surface: requireString(identityFields, 'surface', `${label} surface`),
    };
  });
}

function pickSnapshotSummary(snapshot: StoreSnapshot): StoreSnapshotSummary {
  return {
    id: snapshot.id,
    createdAt: snapshot.createdAt,
    capturedSurfaces: snapshot.capturedSurfaces,
    uncapturedSurfaces: snapshot.uncapturedSurfaces,
  };
}
