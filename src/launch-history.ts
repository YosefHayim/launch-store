// Non-secret local state. Secrets stay in the keychain or environment.

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import type { ShipResult } from './ship.ts';
import type { SigningAssets } from './apple/signing.ts';
import { readJson, readObject, readText } from './unknown-fields.ts';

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
    const value = readJson(text, 'launch state');

    return readLaunchState(value);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code == 'ENOENT') {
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

function readLaunchState(value: unknown): LaunchState {
  if (value == null || typeof value != 'object' || Array.isArray(value)) {
    return {};
  }

  const fields = readObject(value, 'launch state');
  const state: LaunchState = {};
  const signing = readIosSigning(fields['signing']);
  const lastShip = readStoredShip(fields['lastShip']);

  if (signing != null) {
    state.signing = { ios: signing };
  }

  if (lastShip != null) {
    state.lastShip = lastShip;
  }

  return state;
}

function readIosSigning(value: unknown): SigningAssets | null {
  if (value == null || typeof value != 'object' || Array.isArray(value)) {
    return null;
  }

  const iosValue = readObject(value, 'launch state signing')['ios'];

  if (iosValue == null || typeof iosValue != 'object' || Array.isArray(iosValue)) {
    return null;
  }

  const fields = readObject(iosValue, 'launch state iOS signing');
  const bundleIdId = readText(fields, 'bundleIdId');
  const certificateId = readText(fields, 'certificateId');
  const certificateName = readText(fields, 'certificateName');
  const profileName = readText(fields, 'profileName');
  const teamId = readText(fields, 'teamId');
  const identityAccount = readText(fields, 'identityAccount');
  const signingComplete =
    bundleIdId != null &&
    certificateId != null &&
    certificateName != null &&
    profileName != null &&
    teamId != null &&
    identityAccount != null;

  if (!signingComplete) {
    return null;
  }

  return {
    bundleIdId,
    certificateId,
    certificateName,
    profileName,
    teamId,
    identityAccount,
  };
}

function readStoredShip(value: unknown): StoredShip | null {
  if (value == null || typeof value != 'object' || Array.isArray(value)) {
    return null;
  }

  const fields = readObject(value, 'launch state ship');
  const at = readText(fields, 'at');
  const resultsValue = fields['results'];

  if (at == null || !Array.isArray(resultsValue)) {
    return null;
  }

  const results: ShipResult[] = [];

  for (const resultValue of resultsValue) {
    const result = readShipResult(resultValue);

    if (result == null) {
      return null;
    }

    results.push(result);
  }

  return { at, results };
}

function readShipResult(value: unknown): ShipResult | null {
  if (value == null || typeof value != 'object' || Array.isArray(value)) {
    return null;
  }

  const fields = readObject(value, 'launch ship result');
  const platform = readText(fields, 'platform');
  const artifact = readText(fields, 'artifact');
  const uploaded = fields['uploaded'];
  const submitted = fields['submitted'];
  const detailsValue = fields['details'];

  if (platform != 'ios' && platform != 'android') {
    return null;
  }

  if (artifact == null) {
    return null;
  }

  if (typeof uploaded != 'boolean' || typeof submitted != 'boolean') {
    return null;
  }

  if (!Array.isArray(detailsValue)) {
    return null;
  }

  const details: string[] = [];

  for (const detail of detailsValue) {
    if (typeof detail != 'string') {
      return null;
    }

    details.push(detail);
  }

  return { platform, artifact, uploaded, submitted, details };
}
