// launch reports downloads an App Store Connect sales or finance report for the
// vendor number in launch.config.ts. Read only.

import {
  getFinanceReport,
  getSalesReport,
  type AppStoreReport,
} from '#src/apple/app-store-reports';
import type { AppleReportsClient } from '#src/apple/client';
import {
  loadLaunchSettings,
  requireIosApp,
  type LaunchSettings,
} from '#src/settings/launch-settings';
import { createStoreAccess, type StoreAccess } from '#src/store-sync/store-surface';
import { type CliUi, printAgentReport } from '#src/cli/ui';

export interface ReportsTask {
  action: 'sales' | 'finance';
  /** A day, month, or year for sales; an Apple fiscal month for finance. */
  reportDate: string;
}

export interface ReportsCommandRequest {
  ui: CliUi;
  out?: (message: string) => void;
  reportsTask: ReportsTask;
  isAgentReportRequested?: boolean;
  settings?: LaunchSettings;
  settingsPath?: string | undefined;
  storeAccess?: StoreAccess;
}

export async function runReportsCommand(request: ReportsCommandRequest): Promise<void> {
  const settings = request.settings ?? (await loadLaunchSettings(request.settingsPath));
  const vendorNumber = requireIosApp(settings).vendorNumber;
  const hasNoVendorNumber = vendorNumber == null;

  if (hasNoVendorNumber) {
    throw new Error(
      'Set ios.vendorNumber in launch.config.ts (App Store Connect > Payments and Financial Reports).',
    );
  }

  const out = request.out ?? console.log;
  const isAgentReportRequested = request.isAgentReportRequested == true;
  const storeAccess = request.storeAccess ?? createStoreAccess();

  if (!isAgentReportRequested) {
    request.ui.intro('launch reports');
  }

  const client = await storeAccess.getAppleReportsClient();
  const report = await getReport(client, vendorNumber, request.reportsTask);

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

  request.ui.outro('Read only.');
}

function getReport(
  client: AppleReportsClient,
  vendorNumber: string,
  reportsTask: ReportsTask,
): Promise<AppStoreReport> {
  switch (reportsTask.action) {
    case 'sales':
      return getSalesReport(client, vendorNumber, reportsTask.reportDate);
    case 'finance':
      return getFinanceReport(client, vendorNumber, reportsTask.reportDate);
  }
}
