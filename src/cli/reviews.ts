import { parseArgs } from 'node:util';

import { findApp } from '#src/apple/apps';
import { getAppleReview, listAppleReviews, replyToAppleReview } from '#src/apple/customer-reviews';
import { confirmChange } from '#src/confirm-change';
import {
  getPlayReview,
  listPlayReviews,
  replyToPlayReview,
  requirePlayReplyLength,
} from '#src/google-play/reviews';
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
export async function runReviewsCommand(reviewsCommand: ReviewsCommandRequest): Promise<void> {
  const settings = await loadLaunchSettings(reviewsCommand.settingsPath);
  const out = reviewsCommand.out ?? console.log;
  const isAgentReportRequested = reviewsCommand.isAgentReportRequested == true;
  const storeAccess = reviewsCommand.storeAccess ?? createStoreAccess();
  const reviewsTask = reviewsCommand.reviewsTask;

  if (!isAgentReportRequested) {
    reviewsCommand.ui.intro('launch reviews');
  }

  switch (reviewsTask.action) {
    case 'list': {
      const reviews = await listReviews(settings, storeAccess, reviewsCommand.platform);

      if (isAgentReportRequested) {
        printAgentReport(out, 'reviews', { platform: reviewsCommand.platform, reviews });

        return;
      }

      const reviewSummaries = reviews.map(describeReview);

      if (reviewSummaries.length == 0) {
        reviewsCommand.ui.outro('No reviews with words yet.');

        return;
      }

      reviewsCommand.ui.note(reviewSummaries.join('\n\n'), `${reviews.length} newest reviews`);
      reviewsCommand.ui.outro('Reply with launch reviews reply <review id> "<reply>".');

      return;
    }
    case 'get': {
      const review = await getReview({
        settings,
        storeAccess,
        platform: reviewsCommand.platform,
        reviewId: reviewsTask.reviewId,
      });

      if (isAgentReportRequested) {
        printAgentReport(out, 'reviews', { platform: reviewsCommand.platform, reviews: [review] });

        return;
      }

      reviewsCommand.ui.note(describeReview(review), `Review ${review.id}`);
      reviewsCommand.ui.outro('Read only.');

      return;
    }
    case 'reply': {
      if (reviewsCommand.platform == 'android') {
        requirePlayReplyLength(reviewsTask.replyComment);
      }

      await confirmChange(
        { yes: reviewsCommand.yes, confirmation: reviewsCommand.ui },
        `Publish this reply to ${reviewsCommand.platform} review ${reviewsTask.reviewId}? It replaces any earlier reply.\n${reviewsTask.replyComment}`,
      );

      const reply = await replyToReview({
        settings,
        storeAccess,
        platform: reviewsCommand.platform,
        replyPlan: reviewsTask,
      });

      if (isAgentReportRequested) {
        printAgentReport(out, 'reviews', {
          platform: reviewsCommand.platform,
          reviewId: reviewsTask.reviewId,
          reply,
        });

        return;
      }

      reviewsCommand.ui.outro(`Replied to review ${reviewsTask.reviewId}.`);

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
      const appleApp = await findApp(client, iosApp.bundleId);

      return listAppleReviews(client, appleApp.id);
    }
    case 'android': {
      const androidApp = requireAndroidApp(settings);
      const client = await storeAccess.getPlayReviewsClient(androidApp.packageName);

      return listPlayReviews(client, androidApp.packageName);
    }
  }
}

interface GetReviewOptions {
  settings: LaunchSettings;
  storeAccess: StoreAccess;
  platform: Platform;
  reviewId: string;
}

async function getReview({
  settings,
  storeAccess,
  platform,
  reviewId,
}: GetReviewOptions): Promise<StoreReview> {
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

interface ReplyToReviewOptions {
  settings: LaunchSettings;
  storeAccess: StoreAccess;
  platform: Platform;
  replyPlan: ReviewReplyPlan;
}

async function replyToReview({
  settings,
  storeAccess,
  platform,
  replyPlan,
}: ReplyToReviewOptions): Promise<ReviewReply> {
  switch (platform) {
    case 'ios': {
      requireIosApp(settings);

      const client = await storeAccess.getAppleClient();

      return replyToAppleReview(client, replyPlan.reviewId, replyPlan.replyComment);
    }
    case 'android': {
      const androidApp = requireAndroidApp(settings);
      const client = await storeAccess.getPlayReviewsClient(androidApp.packageName);

      return replyToPlayReview({
        client,
        packageName: androidApp.packageName,
        reviewId: replyPlan.reviewId,
        replyComment: replyPlan.replyComment,
      });
    }
  }
}

function describeReview(review: StoreReview): string {
  // Local consts let TypeScript narrow each field through the named checks below.
  const { id, rating, author, writtenAt, comment, reply } = review;
  const headerParts = [id];

  if (rating != null) {
    headerParts.push(`${rating} stars`);
  }

  if (author != null) {
    headerParts.push(author);
  }

  if (writtenAt != null) {
    headerParts.push(writtenAt);
  }

  const reviewLines = [headerParts.join('  ')];

  if (comment != null) {
    reviewLines.push(comment);
  }

  if (reply != null) {
    reviewLines.push(`Reply: ${reply.comment}`);
  }

  return reviewLines.join('\n');
}
