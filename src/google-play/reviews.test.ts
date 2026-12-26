import assert from 'node:assert/strict';
import test from 'node:test';

import type { androidpublisher_v3 } from '@googleapis/androidpublisher';

import {
  getPlayReview,
  listPlayReviews,
  PLAY_REPLY_LIMIT,
  type PlayReviewsClient,
  replyToPlayReview,
} from '#src/google-play/reviews';

const repliedPlayReview: androidpublisher_v3.Schema$Review = {
  reviewId: 'review-1',
  authorName: 'Dana',
  comments: [
    {
      userComment: {
        text: '\tGreat app',
        starRating: 5,
        lastModified: { seconds: '1700000000', nanos: 0 },
      },
    },
    { developerComment: { text: 'Thanks!', lastModified: { seconds: '1700000600' } } },
  ],
};

interface SentReply {
  reviewId: string;
  replyText: string;
}

function createFakePlayReviewsClient(sentReplies: SentReply[]): PlayReviewsClient {
  return {
    reviews: {
      async list(reviewsPage) {
        assert.equal(reviewsPage.packageName, 'com.demo.app');

        return { data: { reviews: [repliedPlayReview, { reviewId: 'review-2', comments: [] }] } };
      },
      async get(reviewLookup) {
        assert.equal(reviewLookup.reviewId, 'review-1');

        return { data: repliedPlayReview };
      },
      async reply(reviewReply) {
        sentReplies.push({
          reviewId: reviewReply.reviewId,
          replyText: reviewReply.requestBody.replyText,
        });

        return {
          data: {
            result: {
              replyText: reviewReply.requestBody.replyText,
              lastEdited: { seconds: '1700001200' },
            },
          },
        };
      },
    },
  };
}

test('listPlayReviews reads the reviewer words and the developer reply', async function listReviews(): Promise<void> {
  const reviews = await listPlayReviews(createFakePlayReviewsClient([]), 'com.demo.app');

  assert.deepEqual(reviews, [
    {
      id: 'review-1',
      author: 'Dana',
      rating: 5,
      comment: 'Great app',
      writtenAt: '2023-11-14T22:13:20.000Z',
      reply: { comment: 'Thanks!', repliedAt: '2023-11-14T22:23:20.000Z' },
    },
    { id: 'review-2', author: null, rating: null, comment: null, writtenAt: null, reply: null },
  ]);
});

test('getPlayReview reads one review', async function getReview(): Promise<void> {
  const review = await getPlayReview(createFakePlayReviewsClient([]), 'com.demo.app', 'review-1');

  assert.equal(review.reply?.comment, 'Thanks!');
});

test('replyToPlayReview sends the reply and returns what Play applied', async function sendReply(): Promise<void> {
  const sentReplies: SentReply[] = [];
  const reply = await replyToPlayReview({
    client: createFakePlayReviewsClient(sentReplies),
    packageName: 'com.demo.app',
    reviewId: 'review-1',
    replyComment: 'Fixed in 1.2.',
  });

  assert.deepEqual(sentReplies, [{ reviewId: 'review-1', replyText: 'Fixed in 1.2.' }]);
  assert.deepEqual(reply, { comment: 'Fixed in 1.2.', repliedAt: '2023-11-14T22:33:20.000Z' });
});

test('replyToPlayReview rejects a reply over the Play limit before sending', async function rejectLongReply(): Promise<void> {
  const sentReplies: SentReply[] = [];

  await assert.rejects(
    function sendLongReply() {
      return replyToPlayReview({
        client: createFakePlayReviewsClient(sentReplies),
        packageName: 'com.demo.app',
        reviewId: 'review-1',
        replyComment: 'a'.repeat(PLAY_REPLY_LIMIT + 1),
      });
    },
    { message: 'A Play reply can have at most 350 characters.' },
  );
  assert.deepEqual(sentReplies, []);
});
