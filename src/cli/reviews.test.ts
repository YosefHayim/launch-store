import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

import { type ReviewsCommandRequest, runReviewsCommand } from '#src/cli/reviews';
import { createProjectFolder, saveSettingsFile } from '#src/cli/settings-folder.fake';
import { createQuietUi, createRecordingUi } from '#src/cli/ui.fake';
import type { PlayReviewsClient } from '#src/google-play/reviews';
import { createFakeStoreAccess } from '#src/store-sync/store-access.fake';

/** An Android app with one review on Google Play, and the replies that Play received. */
async function createReviewedApp(testContext: TestContext) {
  const projectFolder = await createProjectFolder(testContext);
  const settingsPath = await saveSettingsFile(projectFolder, {
    name: 'Demo',
    projectPath: projectFolder,
    android: {
      name: 'Demo',
      packageName: 'com.demo.app',
      version: '1.0.0',
      versionCode: 4,
      track: 'production',
      projectPath: projectFolder,
    },
  });
  const sentReplies: unknown[] = [];
  const playReviewsClient: PlayReviewsClient = {
    reviews: {
      async list() {
        return { data: {} };
      },
      async get() {
        return { data: {} };
      },
      async reply(reviewReply) {
        sentReplies.push(reviewReply);

        return { data: {} };
      },
    },
  };

  const replyCommand: ReviewsCommandRequest = {
    ui: createQuietUi(true),
    settingsPath,
    platform: 'android',
    reviewsTask: { action: 'reply', reviewId: 'review-7', replyComment: 'Thanks, fixed in 1.0.1.' },
    yes: true,
    storeAccess: createFakeStoreAccess({ playReviewsClient }),
  };

  return { sentReplies, replyCommand };
}

test('saying "no" to a reply publishes nothing', async function declineReply(testContext: TestContext) {
  const { sentReplies, replyCommand } = await createReviewedApp(testContext);

  await assert.rejects(
    runReviewsCommand({ ...replyCommand, ui: createQuietUi(false), yes: false }),
    { message: 'Cancelled.' },
  );
  assert.deepEqual(sentReplies, []);
});

test('reviews --json prints one report for each task and nothing else', async function reportReviews(testContext: TestContext) {
  const { replyCommand } = await createReviewedApp(testContext);
  const printedLines: string[] = [];
  const shownLines: string[] = [];
  const agentCommand: ReviewsCommandRequest = {
    ...replyCommand,
    ui: createRecordingUi(true, shownLines),
    out(line) {
      printedLines.push(line);
    },
    isAgentReportRequested: true,
  };

  await runReviewsCommand({ ...agentCommand, reviewsTask: { action: 'list' } });
  await runReviewsCommand(agentCommand);

  const listReport = { schemaVersion: 1, command: 'reviews', platform: 'android', reviews: [] };
  const replyReport = {
    schemaVersion: 1,
    command: 'reviews',
    platform: 'android',
    reviewId: 'review-7',
    reply: { comment: 'Thanks, fixed in 1.0.1.', repliedAt: null },
  };

  assert.deepEqual(shownLines, []);
  assert.deepEqual(printedLines, [
    JSON.stringify(listReport, null, 2),
    JSON.stringify(replyReport, null, 2),
  ]);
});

test('a Google Play reply goes to the chosen review with the written text', async function replyOnPlay(testContext: TestContext) {
  const { sentReplies, replyCommand } = await createReviewedApp(testContext);

  await runReviewsCommand(replyCommand);

  assert.deepEqual(sentReplies, [
    {
      packageName: 'com.demo.app',
      reviewId: 'review-7',
      requestBody: { replyText: 'Thanks, fixed in 1.0.1.' },
    },
  ]);
});

test('a Google Play reply over 350 characters is refused before the user is asked', async function refuseLongReply(testContext: TestContext) {
  const projectFolder = await createProjectFolder(testContext);
  const settingsPath = await saveSettingsFile(projectFolder, {
    name: 'Demo',
    projectPath: projectFolder,
    android: {
      name: 'Demo',
      packageName: 'com.demo.app',
      version: '1.0.0',
      versionCode: 4,
      track: 'production',
      projectPath: projectFolder,
    },
  });
  let isUserAsked = false;

  await assert.rejects(
    runReviewsCommand({
      ui: {
        ...createQuietUi(true),
        async confirm() {
          isUserAsked = true;

          return true;
        },
      },
      settingsPath,
      platform: 'android',
      reviewsTask: { action: 'reply', reviewId: 'review-7', replyComment: 'a'.repeat(351) },
      yes: false,
      storeAccess: createFakeStoreAccess(),
    }),
    { message: 'A Play reply can have at most 350 characters.' },
  );
  assert.equal(isUserAsked, false);
});
