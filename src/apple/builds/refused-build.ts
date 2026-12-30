// Tells whether Apple refused an uploaded build, and why.

import type { AppleRequestClient } from '#src/apple/connection/client';
import {
  type AppleDocument,
  findIncludedResource,
  pickRelationshipId,
  pickSingleResource,
} from '#src/apple/connection/documents';
import { pickFields, pickString } from '#src/unknown-fields';

/**
 * The message for a refused upload, or null while Apple has not refused it.
 * It reads this one upload, because an older refused build can have the same build number.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-builduploads-_id_
 */
export async function findBuildUploadFailure(
  client: AppleRequestClient,
  buildUploadId: string,
): Promise<string | null> {
  const buildUploadDocument = await client.request(
    'GET',
    `/buildUploads/${buildUploadId}?include=build&fields[buildUploads]=state,build&fields[builds]=processingState`,
  );
  const buildUpload = pickSingleResource(buildUploadDocument);
  const uploadState = pickFields(buildUpload?.attributes?.['state']);

  if (uploadState != null && pickString(uploadState, 'state') == 'FAILED') {
    return describeRejection(uploadState['errors']);
  }

  const processingState = pickBuildProcessingState(buildUploadDocument);

  if (processingState == 'FAILED' || processingState == 'INVALID') {
    return `App Store Connect could not process the build (${processingState}).`;
  }

  return null;
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/statedetail */
function describeRejection(uploadErrors: unknown): string {
  const reasons: string[] = [];

  if (Array.isArray(uploadErrors)) {
    for (const uploadError of uploadErrors) {
      const errorFields = pickFields(uploadError) ?? {};
      const reason = pickString(errorFields, 'description') ?? pickString(errorFields, 'code');

      if (reason != null) {
        reasons.push(reason);
      }
    }
  }

  if (reasons.length == 0) {
    return 'App Store Connect rejected the build. Apple gave no reason; look in App Store Connect.';
  }

  return `App Store Connect rejected the build: ${reasons.join(' ')}`;
}

function pickBuildProcessingState(buildUploadDocument: AppleDocument): string | null {
  const uploadFields = pickFields(buildUploadDocument.data);

  if (uploadFields == null) {
    return null;
  }

  const buildId = pickRelationshipId(uploadFields, 'build');
  const buildFields = findIncludedResource(buildUploadDocument, 'builds', buildId);
  const buildAttributes = pickFields(buildFields?.['attributes']);

  if (buildAttributes == null) {
    return null;
  }

  return pickString(buildAttributes, 'processingState');
}
