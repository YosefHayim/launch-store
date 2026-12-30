import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { gzipSync } from 'node:zlib';

import { createAppleReply, createTestAppleCredentials } from '#src/apple/connection/apple-api.fake';
import { findSalesReportFrequency } from '#src/apple/app-store-reports';
import { AppleClient } from '#src/apple/connection/client';
import type { PlayVitalsClient } from '#src/google-play/vitals';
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

  function collectAgentMessage(message: string): void {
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
      out: collectAgentMessage,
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
      out: collectAgentMessage,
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
          out: collectAgentMessage,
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

  it('picks a daily, monthly, or yearly sales report from the date', function picksFrequency() {
    assert.equal(findSalesReportFrequency('2026-11-30'), 'DAILY');
    assert.equal(findSalesReportFrequency('2026-11'), 'MONTHLY');
    assert.equal(findSalesReportFrequency('2026'), 'YEARLY');
    assert.equal(findSalesReportFrequency('2026-1'), null);
  });

  it('rejects a finance date that is not a month', async function rejectsBadFinanceDate() {
    await assert.rejects(
      function runFinanceReportForYear() {
        return runReportsCommand({
          ui: createQuietUi(false),
          out: collectAgentMessage,
          reportsTask: { action: 'finance', reportDate: '2026' },
          isAgentReportRequested: true,
          settings,
          storeAccess: createFakeStoreAccess({ appleReportsClient: client }),
        });
      },
      { message: 'Finance report month 2026 is not an Apple fiscal month (YYYY-MM).' },
    );
    assert.equal(appleFetch.mock.callCount(), 0);
  });

  it('rejects a sales date that is not a day, month, or year', async function rejectsBadDate() {
    await assert.rejects(
      function runReportsWithBadDate() {
        return runReportsCommand({
          ui: createQuietUi(false),
          out: collectAgentMessage,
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

describe('runReportsCommand vitals', function describePlayVitalsReport() {
  let reportingRequest: ReturnType<typeof mock.fn<PlayVitalsClient['request']>>;
  let agentMessages: string[];

  const androidSettings: LaunchSettings = {
    name: 'Demo',
    projectPath: '/unused',
    android: {
      name: 'Demo',
      packageName: 'com.demo.app',
      version: '1.2.0',
      versionCode: 7,
      track: 'internal',
      projectPath: 'android',
    },
  };

  beforeEach(function createPlayVitalsClient() {
    agentMessages = [];
    reportingRequest = mock.fn<PlayVitalsClient['request']>(
      async function replyLikePlayReporting(sentRequest) {
        const route = `${sentRequest.method} ${new URL(sentRequest.url).pathname}`;

        switch (route) {
          case 'GET /v1beta1/apps/com.demo.app/crashRateMetricSet':
            return {
              data: {
                name: 'apps/com.demo.app/crashRateMetricSet',
                freshnessInfo: {
                  freshnesses: [
                    {
                      aggregationPeriod: 'HOURLY',
                      latestEndTime: { year: 2026, month: 12, day: 3 },
                    },
                    {
                      aggregationPeriod: 'DAILY',
                      latestEndTime: {
                        year: 2026,
                        month: 12,
                        day: 2,
                        timeZone: { id: 'America/Los_Angeles' },
                      },
                    },
                  ],
                },
              },
            };
          case 'POST /v1beta1/apps/com.demo.app/crashRateMetricSet:query':
            return {
              data: {
                rows: [
                  {
                    aggregationPeriod: 'DAILY',
                    startTime: { year: 2026, month: 11, day: 30 },
                    metrics: [
                      { metric: 'crashRate', decimalValue: { value: '0.0012' } },
                      { metric: 'userPerceivedCrashRate', decimalValue: {} },
                      { metric: 'distinctUsers', decimalValue: { value: '1500' } },
                    ],
                  },
                  {
                    aggregationPeriod: 'DAILY',
                    startTime: { year: 2026, month: 12, day: 1 },
                    metrics: [{ metric: 'crashRate', decimalValue: { value: '0.002' } }],
                  },
                ],
              },
            };
          case 'GET /v1beta1/apps/com.demo.app/anrRateMetricSet':
            return { data: { name: 'apps/com.demo.app/anrRateMetricSet', freshnessInfo: {} } };
          default:
            throw new Error(`Unexpected ${route}`);
        }
      },
    );
  });

  afterEach(function resetMocks() {
    mock.reset();
  });

  function collectAgentMessage(message: string): void {
    agentMessages.push(message);
  }

  it('reports daily crash rates for the 28 days Play has finished', async function reportsVitals() {
    await runReportsCommand({
      ui: createQuietUi(false),
      out: collectAgentMessage,
      reportsTask: { action: 'vitals' },
      isAgentReportRequested: true,
      settings: androidSettings,
      storeAccess: createFakeStoreAccess({ playVitalsClient: { request: reportingRequest } }),
    });

    const agentReport = requireFields(
      parseDocument(agentMessages[0] ?? '', 'reports json'),
      'reports json',
    );
    const crashQuery = reportingRequest.mock.calls[1]?.arguments[0];

    assert.deepEqual(agentReport, {
      schemaVersion: 1,
      command: 'reports',
      vitals: {
        crashes: [
          { date: '2026-11-30', rate: 0.0012, userPerceivedRate: 0, distinctUsers: 1500 },
          { date: '2026-12-01', rate: 0.002, userPerceivedRate: null, distinctUsers: null },
        ],
        anrs: [],
      },
    });
    assert.deepEqual(crashQuery?.data, {
      timelineSpec: {
        aggregationPeriod: 'DAILY',
        startTime: { year: 2026, month: 11, day: 4, timeZone: { id: 'America/Los_Angeles' } },
        endTime: { year: 2026, month: 12, day: 2, timeZone: { id: 'America/Los_Angeles' } },
      },
      metrics: ['crashRate', 'userPerceivedCrashRate', 'distinctUsers'],
      pageSize: 28,
    });
    assert.equal(reportingRequest.mock.callCount(), 3);
  });

  it('needs an android block before calling Play', async function needsAndroidApp() {
    await assert.rejects(
      function runVitalsWithoutAndroidApp() {
        return runReportsCommand({
          ui: createQuietUi(false),
          out: collectAgentMessage,
          reportsTask: { action: 'vitals' },
          isAgentReportRequested: true,
          settings,
          storeAccess: createFakeStoreAccess({ playVitalsClient: { request: reportingRequest } }),
        });
      },
      { message: 'launch.config.ts has no android block.' },
    );
    assert.equal(reportingRequest.mock.callCount(), 0);
  });
});
