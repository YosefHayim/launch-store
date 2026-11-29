// Non-secret local state. Secrets stay in the keychain or environment.

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import type { ShipResult, SigningAssets } from './types.ts';

export interface StoredShip {
  at: string;
  results: ShipResult[];
}

export interface LaunchState {
  signing?: {
    ios?: SigningAssets;
  };
  lastShip?: StoredShip;
}

export async function readState(projectPath: string): Promise<LaunchState> {
  try {
    const text = await readFile(statePath(projectPath), 'utf8');
    const parsed = JSON.parse(text) as LaunchState;

    if (!isRecord(parsed)) {
      return {};
    }

    return parsed;
  } catch (error) {
    const isMissing = isMissingStateFile(error);

    if (isMissing) {
      return {};
    }

    throw error;
  }
}

export async function writeState(projectPath: string, state: LaunchState): Promise<void> {
  const path = statePath(projectPath);

  await mkdir(resolve(projectPath, '.launch'), { recursive: true });

  await writeFile(path, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
}

export async function recordShip(
  projectPath: string,
  results: ShipResult[],
  signing?: SigningAssets,
): Promise<void> {
  const state = await readState(projectPath);
  const next: LaunchState = {
    ...state,
    lastShip: { at: new Date().toISOString(), results },
  };

  if (signing != null) {
    next.signing = { ...state.signing, ios: signing };
  }

  await writeState(projectPath, next);
}

function statePath(projectPath: string): string {
  return join(projectPath, '.launch', 'state.json');
}

function isRecord(value: unknown): boolean {
  if (typeof value != 'object') {
    return false;
  }

  return value != null;
}

function isMissingStateFile(error: unknown): boolean {
  if (!isErrnoException(error)) {
    return false;
  }

  return error.code == 'ENOENT';
}

function isErrnoException(error: unknown): error is NodeJS.ErrnoException {
  if (!(error instanceof Error)) {
    return false;
  }

  return 'code' in error;
}
