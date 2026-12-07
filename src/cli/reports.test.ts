import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { gzipSync } from 'node:zlib';

import { createAppleReply, createTestAppleCredentials } from '#src/apple/apple-api.fake';
import { AppleClient } from '#src/apple/client';
import type { LaunchSettings } from '#src/settings/launch-settings';
import { createFakeStoreAccess } from '#src/store-sync/store-access.fake';
import { parseDocument, requireFields } from '#src/unknown-fields';
import { runReportsCommand } from '#src/cli/reports';
import { createQuietUi } from '#src/cli/ui.fake';

const iosApp = {
  name: 'Demo',
  bundleId: 'com.demo.app',
  version: '1.2.0',
  buildNumber: 7,
  scheme: 'Demo',
  projectPath: 'ios/Demo.xcodeproj',
};

const settings: LaunchSettings = {
  name: 'Demo',
  projectPath: '/unused',
  ios: { ...iosApp, vendorNumber: '85512345' },
};

describe('runReportsCommand', function describeReportsCommand() {
  let appleFetch: ReturnType<typeof mock.fn<typeof fetch>>;
  let client: AppleClient;
  let agentMessages: string[];

  beforeEach(function createAppleClient() {
    agentMessages = [];
    appleFetch = mock.fn<typeof fetch>(
      async function replyLikeAppStoreConnect(requestTarget, init) {
        const url = new URL(String(requestTarget));
        const route = `${init?.method ?? 'GET'} ${url.pathname}`;

        switch (route) {
          case 'GET /v1/salesReports':
            return new Response(gzipSync('SKU\tUnits\tTitle\r\ndemo.pro\t3\tDemo Pro\r\n'), {
              status: 200,
            });
          case 'GET /v1/financeReports':
            return new Response(gzipSync('Country\tEarned\nUS\t2.97\nTotal\n'), { status: 200 });
          default:
            return createAppleReply({ errors: [{ detail: `Unexpected ${route}` }] }, 404);
        }
      },
    );
    client = new AppleClient(createTestAppleCredentials(), {
      fetchImpl: appleFetch,
      maxRetries: 0,
    });
  });

  afterEach(function resetMocks() {
    mock.reset();
  });

  function recordAgentMessage(message: string): void {
    agentMessages.push(message);
  }

  function pickAgentReport(): Record<string, unknown> {
    return requireFields(parseDocument(agentMessages[0] ?? '', 'reports json'), 'reports json');
  }

  function pickSentUrl(): URL {
    return new URL(String(appleFetch.mock.calls[0]?.arguments[0]));
  }

  it('downloads a monthly sales summary into named columns', async function downloadsSales() {
    await runReportsCommand({
      ui: createQuietUi(false),
      out: recordAgentMessage,
      reportsTask: { action: 'sales', reportDate: '2026-11' },
      isAgentReportRequested: true,
      settings,
      storeAccess: createFakeStoreAccess({ appleReportsClient: client }),
    });

    assert.deepEqual(pickAgentReport(), {
      schemaVersion: 1,
      command: 'reports',
      report: {
        reportType: 'SALES',
        reportDate: '2026-11',
        columns: ['SKU', 'Units', 'Title'],
        reportLines: [{ SKU: 'demo.pro', Units: '3', Title: 'Demo Pro' }],
      },
    });
    assert.equal(pickSentUrl().searchParams.get('filter[frequency]'), 'MONTHLY');
    assert.equal(pickSentUrl().searchParams.get('filter[vendorNumber]'), '85512345');
  });

  it('keeps short summary lines of a finance report', async function downloadsFinance() {
    await runReportsCommand({
      ui: createQuietUi(false),
      out: recordAgentMessage,
      reportsTask: { action: 'finance', reportDate: '2026-11' },
      isAgentReportRequested: true,
      settings,
      storeAccess: createFakeStoreAccess({ appleReportsClient: client }),
    });

    assert.deepEqual(pickAgentReport(), {
      schemaVersion: 1,
      command: 'reports',
      report: {
        reportType: 'FINANCIAL',
        reportDate: '2026-11',
        columns: ['Country', 'Earned'],
        reportLines: [
          { Country: 'US', Earned: '2.97' },
          { Country: 'Total', Earned: '' },
        ],
      },
    });
    assert.equal(pickSentUrl().searchParams.get('filter[regionCode]'), 'ZZ');
  });

  it('asks for the vendor number before calling Apple', async function needsVendorNumber() {
    await assert.rejects(
      function runReportsWithoutVendorNumber() {
        return runReportsCommand({
          ui: createQuietUi(false),
          out: recordAgentMessage,
          reportsTask: { action: 'sales', reportDate: '2026-11' },
          isAgentReportRequested: true,
          settings: { name: 'Demo', projectPath: '/unused', ios: iosApp },
          storeAccess: createFakeStoreAccess({ appleReportsClient: client }),
        });
      },
      {
        message:
          'Set ios.vendorNumber in launch.config.ts (App Store Connect > Payments and Financial Reports).',
      },
    );
    assert.equal(appleFetch.mock.callCount(), 0);
  });

  it('rejects a sales date that is not a day, month, or year', async function rejectsBadDate() {
    await assert.rejects(
      function runReportsWithBadDate() {
        return runReportsCommand({
          ui: createQuietUi(false),
          out: recordAgentMessage,
          reportsTask: { action: 'sales', reportDate: 'last-week' },
          isAgentReportRequested: true,
          settings,
          storeAccess: createFakeStoreAccess({ appleReportsClient: client }),
        });
      },
      {
        message:
          'Sales report date last-week is not a day (YYYY-MM-DD), month (YYYY-MM), or year (YYYY).',
      },
    );
    assert.equal(appleFetch.mock.callCount(), 0);
  });
});
