import { parseArgs } from 'node:util';

import { getAppleReview, listAppleReviews, replyToAppleReview } from '#src/apple/customer-reviews';
import { confirmChange } from '#src/confirm-change';
import { getPlayReview, listPlayReviews, replyToPlayReview } from '#src/google-play/play-reviews';
import {
  loadLaunchSettings,
  requireAndroidApp,
  requireIosApp,
  type LaunchSettings,
  type Platform,
} from '#src/settings/launch-settings';
import type { ReviewReply, StoreReview } from '#src/store-review';
import { createStoreAccess, type StoreAccess } from '#src/store-sync/store-surface';
import { parsePlatformFlag, rejectExtraWords, usageError } from '#src/cli/command-arguments';
import { type CliUi, printAgentReport } from '#src/cli/ui';

/** What launch reviews does: list the newest, show one, or reply to one. */
export type ReviewsTask = ReviewsListing | ReviewLookup | ReviewReplyPlan;

interface ReviewsListing {
  action: 'list';
}

interface ReviewLookup {
  action: 'get';
  reviewId: string;
}

interface ReviewReplyPlan {
  action: 'reply';
  reviewId: string;
  replyComment: string;
}

export interface ReviewsCommandRequest {
  ui: CliUi;
  out?: (message: string) => void;
  settingsPath?: string | undefined;
  platform: Platform;
  reviewsTask: ReviewsTask;
  yes: boolean;
  isAgentReportRequested?: boolean;
  storeAccess?: StoreAccess;
}

export function parseReviewsArguments(commandArguments: string[]) {
  const { values: flags, positionals: words } = parseArgs({
    args: commandArguments,
    allowPositionals: true,
    options: {
      config: { type: 'string' },
      platform: { type: 'string' },
      yes: { type: 'boolean', short: 'y', default: false },
      json: { type: 'boolean', default: false },
    },
  });
  const reviewsTask = parseReviewsTask(words);
  const platform = parsePlatformFlag(flags.platform);

  if (platform == null) {
    throw usageError('reviews needs --platform ios or android.');
  }

  return {
    reviewsTask,
    platform,
    settingsPath: flags.config,
    yes: flags.yes,
    isAgentReportRequested: flags.json,
  };
}

function parseReviewsTask(words: readonly string[]): ReviewsTask {
  const [action, reviewId, replyComment] = words;

  switch (action) {
    case 'list':
      rejectExtraWords(words, 1);

      return { action };
    case 'get':
      rejectExtraWords(words, 2);

      if (reviewId == null) {
        throw usageError('reviews get needs a review ID.');
      }

      return { action, reviewId };
    case 'reply':
      rejectExtraWords(words, 3);

      if (reviewId == null || replyComment == null || replyComment.trim() == '') {
        throw usageError('reviews reply needs a review ID and the reply in quotes.');
      }

      return { action, reviewId, replyComment };
    default:
      throw usageError('reviews needs list, get, or reply.');
  }
}

/** Reads customer reviews, or replies to one after a confirmation, since a reply is public. */
export async function runReviewsCommand(request: ReviewsCommandRequest): Promise<void> {
  const settings = await loadLaunchSettings(request.settingsPath);
  const out = request.out ?? console.log;
  const isAgentReportRequested = request.isAgentReportRequested == true;
  const storeAccess = request.storeAccess ?? createStoreAccess();
  const reviewsTask = request.reviewsTask;

  if (!isAgentReportRequested) {
    request.ui.intro('launch reviews');
  }

  switch (reviewsTask.action) {
    case 'list': {
      const reviews = await listReviews(settings, storeAccess, request.platform);

      if (isAgentReportRequested) {
        printAgentReport(out, 'reviews', { platform: request.platform, reviews });

        return;
      }

      const reviewSummaries = reviews.map(describeReview);
      const hasNoReviews = reviewSummaries.length == 0;

      if (hasNoReviews) {
        request.ui.outro('No reviews with words yet.');

        return;
      }

      request.ui.note(reviewSummaries.join('\n\n'), `${reviews.length} newest reviews`);
      request.ui.outro('Reply with launch reviews reply <review id> "<reply>".');

      return;
    }
    case 'get': {
      const review = await getReview(settings, storeAccess, request.platform, reviewsTask.reviewId);

      if (isAgentReportRequested) {
        printAgentReport(out, 'reviews', { platform: request.platform, reviews: [review] });

        return;
      }

      request.ui.note(describeReview(review), `Review ${review.id}`);
      request.ui.outro('Read only.');

      return;
    }
    case 'reply': {
      await confirmChange(
        { yes: request.yes, confirmation: request.ui },
        `Publish this reply to ${request.platform} review ${reviewsTask.reviewId}? It replaces any earlier reply.\n${reviewsTask.replyComment}`,
      );

      const reply = await replyToReview(settings, storeAccess, request.platform, reviewsTask);

      if (isAgentReportRequested) {
        printAgentReport(out, 'reviews', {
          platform: request.platform,
          reviewId: reviewsTask.reviewId,
          reply,
        });

        return;
      }

      request.ui.outro(`Replied to review ${reviewsTask.reviewId}.`);

      return;
    }
  }
}

async function listReviews(
  settings: LaunchSettings,
  storeAccess: StoreAccess,
  platform: Platform,
): Promise<StoreReview[]> {
  switch (platform) {
    case 'ios': {
      const iosApp = requireIosApp(settings);
      const client = await storeAccess.getAppleClient();
      const appleApp = await client.findApp(iosApp.bundleId);

      return listAppleReviews(client, appleApp.id);
    }
    case 'android': {
      const androidApp = requireAndroidApp(settings);
      const client = await storeAccess.getPlayReviewsClient(androidApp.packageName);

      return listPlayReviews(client, androidApp.packageName);
    }
  }
}

async function getReview(
  settings: LaunchSettings,
  storeAccess: StoreAccess,
  platform: Platform,
  reviewId: string,
): Promise<StoreReview> {
  switch (platform) {
    case 'ios': {
      requireIosApp(settings);

      const client = await storeAccess.getAppleClient();

      return getAppleReview(client, reviewId);
    }
    case 'android': {
      const androidApp = requireAndroidApp(settings);
      const client = await storeAccess.getPlayReviewsClient(androidApp.packageName);

      return getPlayReview(client, androidApp.packageName, reviewId);
    }
  }
}

async function replyToReview(
  settings: LaunchSettings,
  storeAccess: StoreAccess,
  platform: Platform,
  replyPlan: ReviewReplyPlan,
): Promise<ReviewReply> {
  switch (platform) {
    case 'ios': {
      requireIosApp(settings);

      const client = await storeAccess.getAppleClient();

      return replyToAppleReview(client, replyPlan.reviewId, replyPlan.replyComment);
    }
    case 'android': {
      const androidApp = requireAndroidApp(settings);
      const client = await storeAccess.getPlayReviewsClient(androidApp.packageName);

      return replyToPlayReview(
        client,
        androidApp.packageName,
        replyPlan.reviewId,
        replyPlan.replyComment,
      );
    }
  }
}

function describeReview(review: StoreReview): string {
  // Local consts let TypeScript narrow each field through the named checks below.
  const { id, rating, author, writtenAt, comment, reply } = review;
  const headerParts = [id];
  const hasRating = rating != null;

  if (hasRating) {
    headerParts.push(`${rating} stars`);
  }

  const hasAuthor = author != null;

  if (hasAuthor) {
    headerParts.push(author);
  }

  const hasWrittenAt = writtenAt != null;

  if (hasWrittenAt) {
    headerParts.push(writtenAt);
  }

  const reviewLines = [headerParts.join('  ')];
  const hasComment = comment != null;

  if (hasComment) {
    reviewLines.push(comment);
  }

  const hasReply = reply != null;

  if (hasReply) {
    reviewLines.push(`Reply: ${reply.comment}`);
  }

  return reviewLines.join('\n');
}
