// Google Play reviews: read the newest reviews and reply to one. Play returns only
// production reviews that have words and were written or changed in the last week.

import type { androidpublisher_v3 } from '@googleapis/androidpublisher';

import { createAndroidPublisher } from '#src/google-play/client';
import type { ReviewReply, StoreReview } from '#src/store-review';

/** @see https://developers.google.com/android-publisher/reply-to-reviews#replying_to_a_specific_review */
export const PLAY_REPLY_LIMIT = 350;

/** The most reviews one list call returns. */
const PLAY_REVIEWS_PAGE_SIZE = 100;

type PlayReview = androidpublisher_v3.Schema$Review;
type PlayTimestamp = androidpublisher_v3.Schema$Timestamp;

export interface PlayReviewsClient {
  reviews: {
    /** @see https://developers.google.com/android-publisher/api-ref/rest/v3/reviews/list */
    list(reviewsPage: {
      packageName: string;
      maxResults: number;
    }): Promise<{ data: androidpublisher_v3.Schema$ReviewsListResponse }>;

    /** @see https://developers.google.com/android-publisher/api-ref/rest/v3/reviews/get */
    get(reviewLookup: { packageName: string; reviewId: string }): Promise<{ data: PlayReview }>;

    /** @see https://developers.google.com/android-publisher/api-ref/rest/v3/reviews/reply */
    reply(reviewReply: {
      packageName: string;
      reviewId: string;
      requestBody: { replyText: string };
    }): Promise<{ data: androidpublisher_v3.Schema$ReviewsReplyResponse }>;
  };
}

export function createPlayReviewsClient(serviceAccountKey: string): PlayReviewsClient {
  const client = createAndroidPublisher(serviceAccountKey);

  // Adapt overloaded SDK methods to the one call shape this CLI uses.
  return {
    reviews: {
      async list(reviewsPage) {
        const reviewsReply = await client.reviews.list(reviewsPage);

        return { data: reviewsReply.data };
      },
      async get(reviewLookup) {
        const reviewReply = await client.reviews.get(reviewLookup);

        return { data: reviewReply.data };
      },
      async reply(reviewReply) {
        const replyReply = await client.reviews.reply(reviewReply);

        return { data: replyReply.data };
      },
    },
  };
}

/** One page of the newest reviews. */
export async function listPlayReviews(
  client: PlayReviewsClient,
  packageName: string,
): Promise<StoreReview[]> {
  const reviewsPage = await client.reviews.list({
    packageName,
    maxResults: PLAY_REVIEWS_PAGE_SIZE,
  });
  const playReviews = reviewsPage.data.reviews ?? [];

  return playReviews.map(createStoreReview);
}

export async function getPlayReview(
  client: PlayReviewsClient,
  packageName: string,
  reviewId: string,
): Promise<StoreReview> {
  const reviewLookup = await client.reviews.get({ packageName, reviewId });

  return createStoreReview(reviewLookup.data);
}

interface ReplyToPlayReviewOptions {
  client: PlayReviewsClient;
  packageName: string;
  reviewId: string;
  replyComment: string;
}

export function requirePlayReplyLength(replyComment: string): void {
  if (replyComment.length > PLAY_REPLY_LIMIT) {
    throw new Error(`A Play reply can have at most ${PLAY_REPLY_LIMIT} characters.`);
  }
}

/** Sets the reply, or replaces the earlier one. */
export async function replyToPlayReview({
  client,
  packageName,
  reviewId,
  replyComment,
}: ReplyToPlayReviewOptions): Promise<ReviewReply> {
  requirePlayReplyLength(replyComment);

  const replyUpdate = await client.reviews.reply({
    packageName,
    reviewId,
    requestBody: { replyText: replyComment },
  });
  const appliedReply = replyUpdate.data.result;

  return {
    comment: appliedReply?.replyText ?? replyComment,
    repliedAt: pickTimestampDate(appliedReply?.lastEdited),
  };
}

/** Play keeps the reviewer's words first and the developer reply after them. */
function createStoreReview(playReview: PlayReview): StoreReview {
  const reviewId = playReview.reviewId;

  if (reviewId == null) {
    throw new Error('Google Play returned a review without an ID.');
  }

  const comments = playReview.comments ?? [];
  const userComment = comments.find(function isUserComment(comment) {
    return comment.userComment != null;
  })?.userComment;
  const developerComment = comments.find(function isDeveloperComment(comment) {
    return comment.developerComment != null;
  })?.developerComment;
  const developerReply = developerComment?.text;
  let reply: ReviewReply | null = null;

  if (developerReply != null) {
    reply = {
      comment: developerReply,
      repliedAt: pickTimestampDate(developerComment?.lastModified),
    };
  }

  return {
    id: reviewId,
    author: playReview.authorName ?? null,
    rating: userComment?.starRating ?? null,
    comment: userComment?.text?.trim() ?? null,
    writtenAt: pickTimestampDate(userComment?.lastModified),
    reply,
  };
}

/** An ISO 8601 date from Play's seconds since 1970, or null when Play sent none. */
function pickTimestampDate(timestamp: PlayTimestamp | undefined): string | null {
  const seconds = timestamp?.seconds;

  if (seconds == null) {
    return null;
  }

  return new Date(Number(seconds) * 1000).toISOString();
}
