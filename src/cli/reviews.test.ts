import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

import { runReviewsCommand } from '#src/cli/reviews';
import { createProjectFolder, saveSettingsFile } from '#src/cli/settings-folder.fake';
import { createQuietUi } from '#src/cli/ui.fake';
import type { PlayReviewsClient } from '#src/google-play/reviews';
import { createFakeStoreAccess } from '#src/store-sync/store-access.fake';

test('a Google Play reply goes to the chosen review with the written text', async function replyOnPlay(testContext: TestContext) {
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

  await runReviewsCommand({
    ui: createQuietUi(true),
    settingsPath,
    platform: 'android',
    reviewsTask: { action: 'reply', reviewId: 'review-7', replyComment: 'Thanks, fixed in 1.0.1.' },
    yes: true,
    storeAccess: createFakeStoreAccess({ playReviewsClient }),
  });

  assert.deepEqual(sentReplies, [
    {
      packageName: 'com.demo.app',
      reviewId: 'review-7',
      requestBody: { replyText: 'Thanks, fixed in 1.0.1.' },
    },
  ]);
});
