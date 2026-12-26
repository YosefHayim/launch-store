import assert from 'node:assert/strict';
import test from 'node:test';

import type { AppleDocument } from '#src/apple/documents';
import type { AppleReleaseClient } from '#src/apple/client';
import { getAppleReview, listAppleReviews, replyToAppleReview } from '#src/apple/customer-reviews';

const repliedReview = {
  type: 'customerReviews',
  id: 'review-1',
  attributes: {
    rating: 4,
    title: 'Nice',
    body: 'Works well.',
    reviewerNickname: 'Dana',
    createdDate: '2026-11-01T10:00:00-07:00',
  },
  relationships: { response: { data: { type: 'customerReviewResponses', id: 'reply-1' } } },
};

const replyResource = {
  type: 'customerReviewResponses',
  id: 'reply-1',
  attributes: { responseBody: 'Thanks!', lastModifiedDate: '2026-11-02T10:00:00-07:00' },
};

const reviewsDocument: AppleDocument = {
  data: [
    repliedReview,
    { type: 'customerReviews', id: 'review-2', attributes: { rating: 1, body: 'Crashes.' } },
  ],
  included: [replyResource],
};

interface SentRequest {
  method: string;
  path: string;
  document: unknown;
}

function createFakeAppleReviewsClient(
  sentRequests: SentRequest[],
): Pick<AppleReleaseClient, 'request'> {
  return {
    async request(method: string, path: string, document?: unknown): Promise<AppleDocument> {
      sentRequests.push({ method, path, document });

      const isReviewList = path.startsWith('/apps/app-1/customerReviews?sort=-createdDate&');

      if (isReviewList) {
        return reviewsDocument;
      }

      const isReviewLookup = path == '/customerReviews/review-1?include=response';

      if (isReviewLookup) {
        return { data: repliedReview, included: [replyResource] };
      }

      const isReplyCreation = method == 'POST' && path == '/customerReviewResponses';

      if (isReplyCreation) {
        return {
          data: {
            type: 'customerReviewResponses',
            id: 'reply-2',
            attributes: { responseBody: 'Fixed in 1.2.', state: 'PENDING_PUBLISH' },
          },
        };
      }

      throw new Error(`Unexpected ${method} ${path}`);
    },
  };
}

test('listAppleReviews joins the title and review and finds the reply', async function listReviews(): Promise<void> {
  const reviews = await listAppleReviews(createFakeAppleReviewsClient([]), 'app-1');

  assert.deepEqual(reviews, [
    {
      id: 'review-1',
      author: 'Dana',
      rating: 4,
      comment: 'Nice\n\nWorks well.',
      writtenAt: '2026-11-01T10:00:00-07:00',
      reply: { comment: 'Thanks!', repliedAt: '2026-11-02T10:00:00-07:00' },
    },
    {
      id: 'review-2',
      author: null,
      rating: 1,
      comment: 'Crashes.',
      writtenAt: null,
      reply: null,
    },
  ]);
});

test('getAppleReview reads one review with its reply', async function getReview(): Promise<void> {
  const review = await getAppleReview(createFakeAppleReviewsClient([]), 'review-1');

  assert.equal(review.reply?.comment, 'Thanks!');
});

test('replyToAppleReview posts the reply linked to the review', async function sendReply(): Promise<void> {
  const sentRequests: SentRequest[] = [];
  const reply = await replyToAppleReview(
    createFakeAppleReviewsClient(sentRequests),
    'review-1',
    'Fixed in 1.2.',
  );

  assert.deepEqual(sentRequests, [
    {
      method: 'POST',
      path: '/customerReviewResponses',
      document: {
        data: {
          type: 'customerReviewResponses',
          attributes: { responseBody: 'Fixed in 1.2.' },
          relationships: { review: { data: { type: 'customerReviews', id: 'review-1' } } },
        },
      },
    },
  ]);
  assert.deepEqual(reply, { comment: 'Fixed in 1.2.', repliedAt: null });
});
