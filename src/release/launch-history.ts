// Non-secret local state. Secrets stay in the keychain or environment.

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import type { UploadReport } from '#src/release/upload';
import type { SigningAssets } from '#src/apple/signing';
import { pickFields, parseDocument, pickString } from '#src/unknown-fields';

export interface SavedUpload {
  at: string;
  results: UploadReport[];
}

export interface LaunchHistory {
  signing?: {
    ios?: SigningAssets;
  };
  lastUpload?: SavedUpload;
}

export async function loadLaunchHistory(projectPath: string): Promise<LaunchHistory> {
  try {
    const historyFile = await readFile(getLaunchHistoryPath(projectPath), 'utf8');
    const savedHistory = parseDocument(historyFile, 'launch state');

    return parseLaunchHistory(savedHistory);
  } catch (error) {
    const isMissingHistoryFile =
      error instanceof Error && 'code' in error && error.code == 'ENOENT';

    if (isMissingHistoryFile) {
      return {};
    }

    throw error;
  }
}

export async function saveLaunchHistory(
  projectPath: string,
  history: LaunchHistory,
): Promise<void> {
  const path = getLaunchHistoryPath(projectPath);

  await mkdir(resolve(projectPath, '.launch'), { recursive: true });

  await writeFile(path, `${JSON.stringify(history, null, 2)}\n`, 'utf8');
}

export async function saveLastUpload(
  projectPath: string,
  uploadReports: UploadReport[],
  signing?: SigningAssets,
): Promise<void> {
  const history = await loadLaunchHistory(projectPath);
  const nextHistory: LaunchHistory = {
    ...history,
    lastUpload: { at: new Date().toISOString(), results: uploadReports },
  };

  const hasSigning = signing != null;

  if (hasSigning) {
    nextHistory.signing = { ...history.signing, ios: signing };
  }

  await saveLaunchHistory(projectPath, nextHistory);
}

function getLaunchHistoryPath(projectPath: string): string {
  return join(projectPath, '.launch', 'state.json');
}

function parseLaunchHistory(candidate: unknown): LaunchHistory {
  const history: LaunchHistory = {};
  const fields = pickFields(candidate);
  const hasFields = fields != null;

  if (!hasFields) {
    return history;
  }

  const signing = parseIosSigning(fields['signing']);
  const hasSigning = signing != null;

  if (hasSigning) {
    history.signing = { ios: signing };
  }

  const lastUpload = parseSavedUpload(fields['lastUpload']);
  const hasLastUpload = lastUpload != null;

  if (hasLastUpload) {
    history.lastUpload = lastUpload;
  }

  return history;
}

function parseIosSigning(candidate: unknown): SigningAssets | null {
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

  const bundleIdId = pickString(fields, 'bundleIdId');
  const certificateId = pickString(fields, 'certificateId');
  const certificateName = pickString(fields, 'certificateName');
  const profileName = pickString(fields, 'profileName');
  const teamId = pickString(fields, 'teamId');
  const identityAccount = pickString(fields, 'identityAccount');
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

function parseSavedUpload(candidate: unknown): SavedUpload | null {
  const fields = pickFields(candidate);
  const hasFields = fields != null;

  if (!hasFields) {
    return null;
  }

  const at = pickString(fields, 'at');
  const savedReports = fields['results'];
  const hasTimeAndReports = at != null && Array.isArray(savedReports);

  if (!hasTimeAndReports) {
    return null;
  }

  const uploadReports: UploadReport[] = [];

  for (const savedReport of savedReports) {
    const uploadReport = parseUploadReport(savedReport);
    const hasUploadReport = uploadReport != null;

    if (!hasUploadReport) {
      return null;
    }

    uploadReports.push(uploadReport);
  }

  return { at, results: uploadReports };
}

function parseUploadReport(candidate: unknown): UploadReport | null {
  const fields = pickFields(candidate);
  const hasFields = fields != null;

  if (!hasFields) {
    return null;
  }

  const platform = pickString(fields, 'platform');
  const isKnownPlatform = platform == 'ios' || platform == 'android';

  if (!isKnownPlatform) {
    return null;
  }

  const artifact = pickString(fields, 'artifact');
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

  const savedDetails = fields['details'];
  const hasDetailList = Array.isArray(savedDetails);

  if (!hasDetailList) {
    return null;
  }

  const details: string[] = [];

  for (const detail of savedDetails) {
    const isDetailString = typeof detail == 'string';

    if (!isDetailString) {
      return null;
    }

    details.push(detail);
  }

  return { platform, artifact, uploaded, submitted, details };
}
