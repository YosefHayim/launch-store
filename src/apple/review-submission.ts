import type { AppleRequestClient } from '#src/apple/connection/client';
import { pickCreatedResource } from '#src/apple/connection/documents';

/**
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-reviewsubmissions
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-reviewsubmissionitems
 * @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-reviewsubmissions-_id_
 */
export async function submitForReview(
  client: AppleRequestClient,
  appId: string,
  versionId: string,
): Promise<string> {
  const createdSubmission = await client.request('POST', '/reviewSubmissions', {
    data: {
      type: 'reviewSubmissions',
      attributes: { platform: 'IOS' },
      relationships: { app: { data: { type: 'apps', id: appId } } },
    },
  });
  const submission = pickCreatedResource(createdSubmission);

  await client.request('POST', '/reviewSubmissionItems', {
    data: {
      type: 'reviewSubmissionItems',
      relationships: {
        reviewSubmission: { data: { type: 'reviewSubmissions', id: submission.id } },
        appStoreVersion: { data: { type: 'appStoreVersions', id: versionId } },
      },
    },
  });

  await client.request('PATCH', `/reviewSubmissions/${submission.id}`, {
    data: {
      type: 'reviewSubmissions',
      id: submission.id,
      attributes: { submitted: true },
    },
  });

  return submission.id;
}
