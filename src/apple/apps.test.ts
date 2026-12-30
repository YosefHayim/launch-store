import assert from 'node:assert/strict';
import test from 'node:test';

import { findApp } from '#src/apple/apps';
import type { AppleRequestClient } from '#src/apple/connection/client';

test('an app that is not in App Store Connect yet asks the user to create it', async function missingApp(): Promise<void> {
  const emptyStore: AppleRequestClient = {
    async request() {
      return { data: [] };
    },
  };

  await assert.rejects(findApp(emptyStore, 'com.demo.app'), {
    message: 'No App Store Connect app for com.demo.app. Create the app once in App Store Connect.',
  });
});
