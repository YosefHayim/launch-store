// App Store customer reviews: read the newest reviews and reply to one. A reply replaces
// the earlier one and shows after Apple publishes it.

import {
  type AppleDocument,
  type AppleReleaseClient,
  findIncludedResource,
  listDocumentResources,
  pickCreatedResource,
  pickAttribute,
  pickListedAttribute,
  pickRelationshipId,
} from '#src/apple/client';
import type { ReviewReply, StoreReview } from '#src/store-review';
import { pickFields } from '#src/unknown-fields';

/** The most reviews one list call returns is 200; 100 keeps the reply small. */
const APPLE_REVIEWS_PAGE_SIZE = 100;

type AppleReviewsClient = Pick<AppleReleaseClient, 'request'>;

/**
 * One page of the newest reviews with their replies.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-customerreviews
 */
export async function listAppleReviews(
  client: AppleReviewsClient,
  appId: string,
): Promise<StoreReview[]> {
  const reviewsDocument = await client.request(
    'GET',
    `/apps/${appId}/customerReviews?sort=-createdDate&include=response&limit=${APPLE_REVIEWS_PAGE_SIZE}`,
  );

  return listDocumentResources(reviewsDocument).map(function createListedReview(reviewFields) {
    return createStoreReview(reviewsDocument, reviewFields);
  });
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-customerreviews-_id_ */
export async function getAppleReview(
  client: AppleReviewsClient,
  reviewId: string,
): Promise<StoreReview> {
  const reviewDocument = await client.request(
    'GET',
    `/customerReviews/${encodeURIComponent(reviewId)}?include=response`,
  );
  const reviewFields = pickFields(reviewDocument.data);
  const hasNoReview = reviewFields == null;

  if (hasNoReview) {
    throw new Error(`App Store Connect has no review ${reviewId}.`);
  }

  return createStoreReview(reviewDocument, reviewFields);
}

/**
 * Creates the reply, or replaces the earlier one.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-customerreviewresponses
 */
export async function replyToAppleReview(
  client: AppleReviewsClient,
  reviewId: string,
  replyComment: string,
): Promise<ReviewReply> {
  const replyDocument = await client.request('POST', '/customerReviewResponses', {
    data: {
      type: 'customerReviewResponses',
      attributes: { responseBody: replyComment },
      relationships: { review: { data: { type: 'customerReviews', id: reviewId } } },
    },
  });
  const createdReply = pickCreatedResource(replyDocument);

  return {
    comment: pickAttribute(createdReply, 'responseBody') ?? replyComment,
    repliedAt: pickAttribute(createdReply, 'lastModifiedDate'),
  };
}

function createStoreReview(
  reviewsDocument: AppleDocument,
  reviewFields: Record<string, unknown>,
): StoreReview {
  const reviewId = reviewFields['id'];
  const isReviewIdMissing = typeof reviewId != 'string';

  if (isReviewIdMissing) {
    throw new Error('App Store Connect returned a review without an ID.');
  }

  return {
    id: reviewId,
    author: pickListedAttribute(reviewFields, 'reviewerNickname'),
    rating: pickRating(reviewFields),
    comment: joinReviewWords(reviewFields),
    writtenAt: pickListedAttribute(reviewFields, 'createdDate'),
    reply: findIncludedReply(reviewsDocument, reviewFields),
  };
}

function pickRating(reviewFields: Record<string, unknown>): number | null {
  const attributes = pickFields(reviewFields['attributes']);
  const rating = attributes?.['rating'];
  const isRatingNumber = typeof rating == 'number';

  if (!isRatingNumber) {
    return null;
  }

  return rating;
}

/** The title and the review, joined by a blank line when both are there. */
function joinReviewWords(reviewFields: Record<string, unknown>): string | null {
  const reviewParts: string[] = [];

  for (const attributeName of ['title', 'body']) {
    const reviewPart = pickListedAttribute(reviewFields, attributeName);
    const hasReviewPart = reviewPart != null;

    if (hasReviewPart) {
      reviewParts.push(reviewPart);
    }
  }

  const hasNoReviewParts = reviewParts.length == 0;

  if (hasNoReviewParts) {
    return null;
  }

  return reviewParts.join('\n\n');
}

function findIncludedReply(
  reviewsDocument: AppleDocument,
  reviewFields: Record<string, unknown>,
): ReviewReply | null {
  const replyId = pickRelationshipId(reviewFields, 'response');
  const replyFields = findIncludedResource(reviewsDocument, 'customerReviewResponses', replyId);
  const hasNoReplyFields = replyFields == null;

  if (hasNoReplyFields) {
    return null;
  }

  const replyComment = pickListedAttribute(replyFields, 'responseBody');
  const hasNoReplyComment = replyComment == null;

  if (hasNoReplyComment) {
    return null;
  }

  return {
    comment: replyComment,
    repliedAt: pickListedAttribute(replyFields, 'lastModifiedDate'),
  };
}
