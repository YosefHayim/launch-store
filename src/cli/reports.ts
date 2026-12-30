// launch reports downloads an App Store Connect sales or finance report for the
// vendor number in launch.config.ts, or the daily Play crash and ANR rates of the
// Android app. Read only.

import { parseArgs } from 'node:util';

import {
  getFinanceReport,
  getSalesReport,
  type AppStoreReport,
} from '#src/apple/app-store-reports';
import type { AppleReportsClient } from '#src/apple/connection/client';
import { getPlayVitals, type PlayDailyRate } from '#src/google-play/vitals';
import {
  loadLaunchSettings,
  requireAndroidApp,
  requireIosApp,
  type LaunchSettings,
} from '#src/settings/launch-settings';
import { createStoreAccess, type StoreAccess } from '#src/store-sync/store-surface';
import { rejectExtraWords, usageError } from '#src/cli/command-arguments';
import { type CommandReport, runReportedCommand } from '#src/cli/command-report';
import type { CliUi } from '#src/cli/ui';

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

export function runReportsCommand(reportsCommand: ReportsCommandRequest): Promise<void> {
  return runReportedCommand('reports', reportsCommand, downloadReport);
}

async function downloadReport(reportsCommand: ReportsCommandRequest): Promise<CommandReport> {
  const settings =
    reportsCommand.settings ?? (await loadLaunchSettings(reportsCommand.settingsPath));
  const reportsTask = reportsCommand.reportsTask;

  if (reportsTask.action == 'vitals') {
    return reportPlayVitals(reportsCommand, requireAndroidApp(settings).packageName);
  }

  const vendorNumber = requireIosApp(settings).vendorNumber;

  if (vendorNumber == null) {
    throw new Error(
      'Set ios.vendorNumber in launch.config.ts (App Store Connect > Payments and Financial Reports).',
    );
  }

  const storeAccess = reportsCommand.storeAccess ?? createStoreAccess();

  reportsCommand.ui.intro('launch reports');

  const client = await storeAccess.getAppleReportsClient();
  const report = await getReport(client, vendorNumber, reportsTask);
  const tableLines = report.reportLines.map(function joinReportLine(reportLine) {
    const cells = report.columns.map(function pickCell(column) {
      return reportLine[column];
    });

    return cells.join('\t');
  });

  return {
    agentFields: { report },
    plainLines: [report.columns.join('\t'), ...tableLines],
    noteTitle: null,
    noteLines: [],
    closingLine: 'Read only.',
  };
}

async function reportPlayVitals(
  reportsCommand: ReportsCommandRequest,
  packageName: string,
): Promise<CommandReport> {
  const storeAccess = reportsCommand.storeAccess ?? createStoreAccess();

  reportsCommand.ui.intro('launch reports vitals');

  const client = await storeAccess.getPlayVitalsClient(packageName);
  const vitals = await getPlayVitals(client, packageName);

  return {
    agentFields: { vitals },
    plainLines: [
      'Crashes: date, crash rate, user-perceived crash rate, distinct users',
      ...vitals.crashes.map(joinDailyRate),
      'ANRs: date, ANR rate, user-perceived ANR rate, distinct users',
      ...vitals.anrs.map(joinDailyRate),
    ],
    noteTitle: null,
    noteLines: [],
    closingLine: 'Read only. Dates are in the Play time zone, America/Los_Angeles.',
  };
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
