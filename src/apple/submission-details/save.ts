import type { AppleRequestClient } from '#src/apple/connection/client';
import type { AppleResource } from '#src/apple/connection/documents';
import type { AppInfoSnapshot } from '#src/apple/versions/app-info';
import type { PlannedAttribute } from '#src/apple/submission-details/changes';

/** @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-ageratingdeclarations-_id_ */
export async function updateAgeRating(
  client: AppleRequestClient,
  appInfo: AppInfoSnapshot,
  plannedAttributes: readonly PlannedAttribute[],
): Promise<void> {
  const ageRatingDeclarationId = appInfo.ageRatingDeclarationId;

  if (ageRatingDeclarationId == null) {
    throw new Error(`App info ${appInfo.id} has no age rating declaration.`);
  }

  await client.request('PATCH', `/ageRatingDeclarations/${ageRatingDeclarationId}`, {
    data: {
      type: 'ageRatingDeclarations',
      id: ageRatingDeclarationId,
      attributes: pickPlannedAnswers(plannedAttributes),
    },
  });
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-appinfos-_id_ */
export async function updateCategories(
  client: AppleRequestClient,
  appInfoId: string,
  plannedAttributes: readonly PlannedAttribute[],
): Promise<void> {
  const categoryRelationships = Object.fromEntries(
    plannedAttributes.map(function linkCategory(plannedAttribute) {
      return [plannedAttribute.field, { data: createCategoryLinkage(plannedAttribute.planned) }];
    }),
  );

  await client.request('PATCH', `/appInfos/${appInfoId}`, {
    data: { type: 'appInfos', id: appInfoId, relationships: categoryRelationships },
  });
}

/** A null linkage clears the category slot. */
function createCategoryLinkage(
  categoryId: string | boolean | null,
): { type: 'appCategories'; id: string } | null {
  if (typeof categoryId == 'string') {
    return { type: 'appCategories', id: categoryId };
  }

  return null;
}

interface SaveReviewDetailOptions {
  client: AppleRequestClient;
  versionId: string;
  reviewDetail: AppleResource | null;
  plannedAttributes: readonly PlannedAttribute[];
}

/**
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-appstorereviewdetails
 * @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-appstorereviewdetails-_id_
 */
export async function saveReviewDetail({
  client,
  versionId,
  reviewDetail,
  plannedAttributes,
}: SaveReviewDetailOptions): Promise<void> {
  const reviewAttributes = pickPlannedAnswers(plannedAttributes);

  if (reviewDetail != null) {
    await client.request('PATCH', `/appStoreReviewDetails/${reviewDetail.id}`, {
      data: { type: 'appStoreReviewDetails', id: reviewDetail.id, attributes: reviewAttributes },
    });

    return;
  }

  await client.request('POST', '/appStoreReviewDetails', {
    data: {
      type: 'appStoreReviewDetails',
      attributes: reviewAttributes,
      relationships: { appStoreVersion: { data: { type: 'appStoreVersions', id: versionId } } },
    },
  });
}

function pickPlannedAnswers(
  plannedAttributes: readonly PlannedAttribute[],
): Record<string, string | boolean | null> {
  return Object.fromEntries(
    plannedAttributes.map(function pickPlannedAnswer(plannedAttribute) {
      return [plannedAttribute.field, plannedAttribute.planned];
    }),
  );
}
