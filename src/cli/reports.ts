// launch reports downloads an App Store Connect sales or finance report for the
// vendor number in launch.config.ts, or the daily Play crash and ANR rates of the
// Android app. Read only.

import { parseArgs } from 'node:util';

import {
  getFinanceReport,
  getSalesReport,
  type AppStoreReport,
} from '#src/apple/app-store-reports';
import type { AppleReportsClient } from '#src/apple/client';
import { getPlayVitals, type PlayDailyRate } from '#src/google-play/vitals';
import {
  loadLaunchSettings,
  requireAndroidApp,
  requireIosApp,
  type LaunchSettings,
} from '#src/settings/launch-settings';
import { createStoreAccess, type StoreAccess } from '#src/store-sync/store-surface';
import { rejectExtraWords, usageError } from '#src/cli/command-arguments';
import { type CliUi, printAgentReport } from '#src/cli/ui';

export interface AppStoreReportTask {
  action: 'sales' | 'finance';
  /** A day, month, or year for sales; an Apple fiscal month for finance. */
  reportDate: string;
}

export interface PlayVitalsTask {
  action: 'vitals';
}

export type ReportsTask = AppStoreReportTask | PlayVitalsTask;

export interface ReportsCommandRequest {
  ui: CliUi;
  out?: (message: string) => void;
  reportsTask: ReportsTask;
  isAgentReportRequested?: boolean;
  settings?: LaunchSettings;
  settingsPath?: string | undefined;
  storeAccess?: StoreAccess;
}

export function parseReportsArguments(commandArguments: string[]) {
  const { values: flags, positionals: words } = parseArgs({
    args: commandArguments,
    allowPositionals: true,
    options: {
      config: { type: 'string' },
      json: { type: 'boolean', default: false },
    },
  });

  return {
    reportsTask: parseReportsTask(words),
    settingsPath: flags.config,
    isAgentReportRequested: flags.json,
  };
}

function parseReportsTask(words: readonly string[]): ReportsTask {
  const [action, reportDate] = words;

  switch (action) {
    case 'sales':
      rejectExtraWords(words, 2);

      if (reportDate == null) {
        throw usageError(
          'reports sales needs a day (YYYY-MM-DD), month (YYYY-MM), or year (YYYY).',
        );
      }

      return { action, reportDate };
    case 'finance':
      rejectExtraWords(words, 2);

      if (reportDate == null) {
        throw usageError('reports finance needs an Apple fiscal month (YYYY-MM).');
      }

      return { action, reportDate };
    case 'vitals':
      rejectExtraWords(words, 1);

      return { action };
    default:
      throw usageError('reports needs sales, finance, or vitals.');
  }
}

export async function runReportsCommand(reportsCommand: ReportsCommandRequest): Promise<void> {
  const settings =
    reportsCommand.settings ?? (await loadLaunchSettings(reportsCommand.settingsPath));
  const reportsTask = reportsCommand.reportsTask;

  if (reportsTask.action == 'vitals') {
    await reportPlayVitals(reportsCommand, requireAndroidApp(settings).packageName);

    return;
  }

  const vendorNumber = requireIosApp(settings).vendorNumber;

  if (vendorNumber == null) {
    throw new Error(
      'Set ios.vendorNumber in launch.config.ts (App Store Connect > Payments and Financial Reports).',
    );
  }

  const out = reportsCommand.out ?? console.log;
  const isAgentReportRequested = reportsCommand.isAgentReportRequested == true;
  const storeAccess = reportsCommand.storeAccess ?? createStoreAccess();

  if (!isAgentReportRequested) {
    reportsCommand.ui.intro('launch reports');
  }

  const client = await storeAccess.getAppleReportsClient();
  const report = await getReport(client, vendorNumber, reportsTask);

  if (isAgentReportRequested) {
    printAgentReport(out, 'reports', { report });

    return;
  }

  out(report.columns.join('\t'));

  for (const reportLine of report.reportLines) {
    const cells = report.columns.map(function pickCell(column) {
      return reportLine[column];
    });

    out(cells.join('\t'));
  }

  reportsCommand.ui.outro('Read only.');
}

async function reportPlayVitals(
  reportsCommand: ReportsCommandRequest,
  packageName: string,
): Promise<void> {
  const out = reportsCommand.out ?? console.log;
  const isAgentReportRequested = reportsCommand.isAgentReportRequested == true;
  const storeAccess = reportsCommand.storeAccess ?? createStoreAccess();

  if (!isAgentReportRequested) {
    reportsCommand.ui.intro('launch reports vitals');
  }

  const client = await storeAccess.getPlayVitalsClient(packageName);
  const vitals = await getPlayVitals(client, packageName);

  if (isAgentReportRequested) {
    printAgentReport(out, 'reports', { vitals });

    return;
  }

  out('Crashes: date, crash rate, user-perceived crash rate, distinct users');
  vitals.crashes.forEach(function printDailyCrashRate(dailyRate) {
    out(joinDailyRate(dailyRate));
  });
  out('ANRs: date, ANR rate, user-perceived ANR rate, distinct users');
  vitals.anrs.forEach(function printDailyAnrRate(dailyRate) {
    out(joinDailyRate(dailyRate));
  });
  reportsCommand.ui.outro('Read only. Dates are in the Play time zone, America/Los_Angeles.');
}

function joinDailyRate(dailyRate: PlayDailyRate): string {
  const cells = [
    dailyRate.date,
    dailyRate.rate,
    dailyRate.userPerceivedRate,
    dailyRate.distinctUsers,
  ].map(function pickCell(cell) {
    return String(cell ?? '-');
  });

  return cells.join('\t');
}

function getReport(
  client: AppleReportsClient,
  vendorNumber: string,
  reportsTask: AppStoreReportTask,
): Promise<AppStoreReport> {
  switch (reportsTask.action) {
    case 'sales':
      return getSalesReport(client, vendorNumber, reportsTask.reportDate);
    case 'finance':
      return getFinanceReport(client, vendorNumber, reportsTask.reportDate);
  }
}
