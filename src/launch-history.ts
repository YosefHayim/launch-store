// Non-secret local state. Secrets stay in the keychain or environment.

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import type { ShipResult } from './ship.ts';
import type { SigningAssets } from './apple/signing.ts';
import { pickFields, readJson, readText } from './unknown-fields.ts';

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
    const isMissingStateFile = error instanceof Error && 'code' in error && error.code == 'ENOENT';

    if (isMissingStateFile) {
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

  const hasSigning = signing != null;

  if (hasSigning) {
    next.signing = { ...state.signing, ios: signing };
  }

  await writeState(projectPath, next);
}

function statePath(projectPath: string): string {
  return join(projectPath, '.launch', 'state.json');
}

function readLaunchState(candidate: unknown): LaunchState {
  const state: LaunchState = {};
  const fields = pickFields(candidate);
  const hasFields = fields != null;

  if (!hasFields) {
    return state;
  }

  const signing = readIosSigning(fields['signing']);
  const hasSigning = signing != null;

  if (hasSigning) {
    state.signing = { ios: signing };
  }

  const lastShip = readStoredShip(fields['lastShip']);
  const hasLastShip = lastShip != null;

  if (hasLastShip) {
    state.lastShip = lastShip;
  }

  return state;
}

function readIosSigning(candidate: unknown): SigningAssets | null {
  const signingFields = pickFields(candidate);
  const hasSigningFields = signingFields != null;

  if (!hasSigningFields) {
    return null;
  }

  const fields = pickFields(signingFields['ios']);
  const hasIosFields = fields != null;

  if (!hasIosFields) {
    return null;
  }

  const bundleIdId = readText(fields, 'bundleIdId');
  const certificateId = readText(fields, 'certificateId');
  const certificateName = readText(fields, 'certificateName');
  const profileName = readText(fields, 'profileName');
  const teamId = readText(fields, 'teamId');
  const identityAccount = readText(fields, 'identityAccount');
  const isSigningComplete =
    bundleIdId != null &&
    certificateId != null &&
    certificateName != null &&
    profileName != null &&
    teamId != null &&
    identityAccount != null;

  if (!isSigningComplete) {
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

function readStoredShip(candidate: unknown): StoredShip | null {
  const fields = pickFields(candidate);
  const hasFields = fields != null;

  if (!hasFields) {
    return null;
  }

  const at = readText(fields, 'at');
  const resultsValue = fields['results'];
  const hasTimeAndResults = at != null && Array.isArray(resultsValue);

  if (!hasTimeAndResults) {
    return null;
  }

  const results: ShipResult[] = [];

  for (const resultValue of resultsValue) {
    const result = readShipResult(resultValue);
    const hasShipResult = result != null;

    if (!hasShipResult) {
      return null;
    }

    results.push(result);
  }

  return { at, results };
}

function readShipResult(candidate: unknown): ShipResult | null {
  const fields = pickFields(candidate);
  const hasFields = fields != null;

  if (!hasFields) {
    return null;
  }

  const platform = readText(fields, 'platform');
  const isKnownPlatform = platform == 'ios' || platform == 'android';

  if (!isKnownPlatform) {
    return null;
  }

  const artifact = readText(fields, 'artifact');
  const hasArtifact = artifact != null;

  if (!hasArtifact) {
    return null;
  }

  const uploaded = fields['uploaded'];
  const submitted = fields['submitted'];
  const hasDeliveryFlags = typeof uploaded == 'boolean' && typeof submitted == 'boolean';

  if (!hasDeliveryFlags) {
    return null;
  }

  const detailsValue = fields['details'];
  const hasDetailList = Array.isArray(detailsValue);

  if (!hasDetailList) {
    return null;
  }

  const details: string[] = [];

  for (const detail of detailsValue) {
    const isDetailText = typeof detail == 'string';

    if (!isDetailText) {
      return null;
    }

    details.push(detail);
  }

  return { platform, artifact, uploaded, submitted, details };
}
