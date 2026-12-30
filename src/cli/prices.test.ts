import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

import { runPricesCommand } from '#src/cli/prices';
import { createProjectFolder, saveSettingsFile } from '#src/cli/settings-folder.fake';
import { createRecordingUi } from '#src/cli/ui.fake';
import type { AppleRequestClient } from '#src/apple/connection/client';
import type { AppleDocument } from '#src/apple/connection/documents';
import { createFakeStoreAccess } from '#src/store-sync/store-access.fake';

/** The App Store with one price tier of 0.99 in the USA, which costs 0.99 GBP in Great Britain. */
const appleClient: AppleRequestClient = {
  async request(_method: string, path: string): Promise<AppleDocument> {
    if (path.startsWith('/apps?')) {
      return { data: [{ id: 'app-1', attributes: { bundleId: 'com.demo.app' } }] };
    }

    if (path.includes('/equalizations')) {
      return {
        data: [
          {
            id: 'point-gbr',
            type: 'appPricePoints',
            attributes: { customerPrice: '0.99' },
            relationships: { territory: { data: { type: 'territories', id: 'GBR' } } },
          },
        ],
        included: [{ id: 'GBR', type: 'territories', attributes: { currency: 'GBP' } }],
      };
    }

    return {
      data: [{ id: 'point-usa', type: 'appPricePoints', attributes: { customerPrice: '0.99' } }],
    };
  },
};

test('prices --json lists the price in every region and prints nothing else', async function reportPrices(testContext: TestContext) {
  const projectFolder = await createProjectFolder(testContext);
  const settingsPath = await saveSettingsFile(projectFolder, {
    name: 'Demo',
    projectPath: projectFolder,
    ios: {
      name: 'Demo',
      bundleId: 'com.demo.app',
      version: '1.0.0',
      buildNumber: 4,
      scheme: 'Demo',
      projectPath: projectFolder,
    },
  });
  const printedLines: string[] = [];
  const shownLines: string[] = [];

  await runPricesCommand({
    ui: createRecordingUi(true, shownLines),
    out(line) {
      printedLines.push(line);
    },
    settingsPath,
    platform: 'ios',
    basePrice: { amount: '0.99', priceCode: 'USA' },
    isAgentReportRequested: true,
    storeAccess: createFakeStoreAccess({ appleClient }),
  });

  assert.deepEqual(shownLines, []);
  assert.deepEqual(printedLines, [
    `{
  "schemaVersion": 1,
  "command": "prices",
  "platform": "ios",
  "regionPrices": [
    {
      "region": "GBR",
      "price": "0.99 GBP"
    }
  ]
}`,
  ]);
});
