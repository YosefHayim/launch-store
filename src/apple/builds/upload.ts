// Uploads the IPA of a build to App Store Connect, and waits until Apple has processed it.

import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { basename } from 'node:path';
import { setTimeout } from 'node:timers/promises';

import { findBuildUploadFailure } from '#src/apple/builds/refused-build';
import { findBuild } from '#src/apple/builds/find-build';
import type { AppleRequestClient } from '#src/apple/connection/client';
import { pickUploadOperations, putUploadParts } from '#src/apple/connection/part-upload';
import { pickCreatedResource } from '#src/apple/connection/documents';
import { pickErrorMessage } from '#src/unknown-fields';

const BUILD_POLL_INTERVAL_MILLISECONDS = 5000;
// One check every 5 seconds for about 30 minutes.
const BUILD_POLL_ATTEMPTS = 360;
// A dropped connection may fail a few checks before it comes back.
const FAILED_CHECKS_LIMIT = 5;

export interface IpaUploadRequest {
  appId: string;
  bundleId: string;
  version: string;
  buildNumber: number;
  ipaPath: string;
}

export interface IpaUploadDependencies {
  fetchImpl?: typeof fetch;
  sleep?: (milliseconds: number) => Promise<void>;
  pollAttempts?: number;
  pollIntervalMilliseconds?: number;
}

export interface ProcessedBuild {
  id: string;
  version: string;
}

/**
 * Returns the id of the build upload, which waitForBuild needs.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-builduploads
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-builduploadfiles
 * @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-builduploadfiles-_id_
 */
export async function uploadIpa(
  client: AppleRequestClient,
  uploadRequest: IpaUploadRequest,
  dependencies: IpaUploadDependencies = {},
): Promise<string> {
  const created = await client.request('POST', '/buildUploads', {
    data: {
      type: 'buildUploads',
      attributes: {
        cfBundleShortVersionString: uploadRequest.version,
        cfBundleVersion: String(uploadRequest.buildNumber),
        platform: 'IOS',
      },
      relationships: { app: { data: { type: 'apps', id: uploadRequest.appId } } },
    },
  });
  const buildUpload = pickCreatedResource(created);
  const fileSize = (await stat(uploadRequest.ipaPath)).size;

  const reserved = await client.request('POST', '/buildUploadFiles', {
    data: {
      type: 'buildUploadFiles',
      attributes: {
        fileName: basename(uploadRequest.ipaPath),
        fileSize,
        assetType: 'ASSET',
        uti: 'com.apple.ipa',
      },
      relationships: {
        buildUpload: { data: { type: 'buildUploads', id: buildUpload.id } },
      },
    },
  });
  const reservedFile = pickCreatedResource(reserved);
  // The reservation response contains the pre-signed PUT parts for the IPA.
  const operations = pickUploadOperations(reservedFile);

  if (operations.length == 0) {
    throw new Error('App Store Connect reserved the IPA but returned no upload parts.');
  }

  const uploadFetch = dependencies.fetchImpl ?? fetch;

  await putUploadParts({
    operations,
    filePath: uploadRequest.ipaPath,
    fileSize,
    fetchImpl: uploadFetch,
    sleep: dependencies.sleep,
  });

  const checksum = createHash('md5')
    .update(await readFile(uploadRequest.ipaPath))
    .digest('hex');

  // ASC expects the MD5 value inside the Checksums.file object.
  await client.request('PATCH', `/buildUploadFiles/${reservedFile.id}`, {
    data: {
      type: 'buildUploadFiles',
      id: reservedFile.id,
      attributes: {
        uploaded: true,
        sourceFileChecksums: {
          file: { algorithm: 'MD5', hash: checksum },
        },
      },
    },
  });

  return buildUpload.id;
}

interface WaitForBuildOptions {
  client: AppleRequestClient;
  appId: string;
  version: string;
  buildNumber: number;
  /** The id uploadIpa returned. */
  buildUploadId: string;
  dependencies?: IpaUploadDependencies | undefined;
}

/** Waits until Apple has processed the uploaded build, and stops when Apple refuses it. */
export async function waitForBuild({
  client,
  appId,
  version,
  buildNumber,
  buildUploadId,
  dependencies = {},
}: WaitForBuildOptions): Promise<ProcessedBuild> {
  const interval = dependencies.pollIntervalMilliseconds ?? BUILD_POLL_INTERVAL_MILLISECONDS;
  const sleep = dependencies.sleep ?? setTimeout;
  let remainingChecks = dependencies.pollAttempts ?? BUILD_POLL_ATTEMPTS;
  let failedChecksInARow = 0;

  while (remainingChecks > 0) {
    // biome-ignore lint/performance/noAwaitInLoops: each check waits for the one before.
    const buildCheck = await checkUploadedBuild({
      client,
      appId,
      version,
      buildNumber,
      buildUploadId,
    });

    switch (buildCheck.outcome) {
      case 'ready':
        return { id: buildCheck.buildId, version };
      case 'refused':
        throw new Error(buildCheck.reason);
      case 'processing':
        failedChecksInARow = 0;
        break;
      case 'check-failed':
        failedChecksInARow += 1;

        if (failedChecksInARow == FAILED_CHECKS_LIMIT) {
          const problem = pickErrorMessage(buildCheck.error);

          throw new Error(
            `The build is uploaded, but launch cannot check it. Look in App Store Connect before you upload again. ${problem}`,
            { cause: buildCheck.error },
          );
        }

        break;
    }

    await sleep(interval);
    remainingChecks -= 1;
  }

  throw new Error(
    'The build is uploaded, but Apple is still processing it. Look in App Store Connect before you upload again.',
  );
}

type UploadedBuildCheck =
  | { outcome: 'ready'; buildId: string }
  | { outcome: 'refused'; reason: string }
  | { outcome: 'processing' }
  | { outcome: 'check-failed'; error: unknown };

/** One look at the uploaded build. A connection problem is an outcome, so the wait can go on. */
async function checkUploadedBuild({
  client,
  appId,
  version,
  buildNumber,
  buildUploadId,
}: WaitForBuildOptions): Promise<UploadedBuildCheck> {
  try {
    const processedBuild = await findBuild({ client, appId, version, buildNumber });

    if (processedBuild != null) {
      return { outcome: 'ready', buildId: processedBuild.id };
    }

    const uploadFailure = await findBuildUploadFailure(client, buildUploadId);

    if (uploadFailure != null) {
      return { outcome: 'refused', reason: uploadFailure };
    }

    return { outcome: 'processing' };
  } catch (error) {
    return { outcome: 'check-failed', error };
  }
}
