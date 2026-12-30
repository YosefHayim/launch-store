// Sales and finance reports from App Store Connect, split into named columns per line.

import type { AppleReportsClient } from '#src/apple/connection/client';
import { fitsDigitShape } from '#src/character-checks';

type SalesReportFrequency = 'DAILY' | 'MONTHLY' | 'YEARLY';

export interface AppStoreReport {
  reportType: 'SALES' | 'FINANCIAL';
  reportDate: string;
  columns: string[];
  /** One entry per report line, keyed by column name. */
  reportLines: Record<string, string>[];
}

/** The report length a date asks for: a day, a month, or a year; null for any other date. */
export function findSalesReportFrequency(reportDate: string): SalesReportFrequency | null {
  if (fitsDigitShape(reportDate, '0000-00-00')) {
    return 'DAILY';
  }

  if (fitsDigitShape(reportDate, '0000-00')) {
    return 'MONTHLY';
  }

  if (fitsDigitShape(reportDate, '0000')) {
    return 'YEARLY';
  }

  return null;
}

/**
 * Units and proceeds summed per product for one day, month, or year.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-salesreports
 */
export async function getSalesReport(
  client: AppleReportsClient,
  vendorNumber: string,
  reportDate: string,
): Promise<AppStoreReport> {
  const frequency = findSalesReportFrequency(reportDate);

  if (frequency == null) {
    throw new Error(
      `Sales report date ${reportDate} is not a day (YYYY-MM-DD), month (YYYY-MM), or year (YYYY).`,
    );
  }

  const reportFile = await client.getReport(
    `/salesReports?filter[vendorNumber]=${encodeURIComponent(vendorNumber)}&filter[reportType]=SALES&filter[reportSubType]=SUMMARY&filter[frequency]=${frequency}&filter[reportDate]=${reportDate}&filter[version]=1_0`,
  );

  return { reportType: 'SALES', reportDate, ...splitReportColumns(reportFile) };
}

/**
 * Earnings for one Apple fiscal month, all countries and regions together (region ZZ).
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-financereports
 */
export async function getFinanceReport(
  client: AppleReportsClient,
  vendorNumber: string,
  fiscalMonth: string,
): Promise<AppStoreReport> {
  if (!fitsDigitShape(fiscalMonth, '0000-00')) {
    throw new Error(`Finance report month ${fiscalMonth} is not an Apple fiscal month (YYYY-MM).`);
  }

  const reportFile = await client.getReport(
    `/financeReports?filter[vendorNumber]=${encodeURIComponent(vendorNumber)}&filter[reportType]=FINANCIAL&filter[regionCode]=ZZ&filter[reportDate]=${fiscalMonth}`,
  );

  return { reportType: 'FINANCIAL', reportDate: fiscalMonth, ...splitReportColumns(reportFile) };
}

/** Apple reports are tab-separated: the first line names the columns. */
function splitReportColumns(reportFile: string): Pick<AppStoreReport, 'columns' | 'reportLines'> {
  const allLines = reportFile.replaceAll('\r\n', '\n').split('\n');
  const filledLines = allLines.filter(function isFilledLine(line) {
    return line.length > 0;
  });
  const [headerLine, ...reportFileLines] = filledLines;

  if (headerLine == null) {
    return { columns: [], reportLines: [] };
  }

  const columns = headerLine.split('\t');
  const reportLines = reportFileLines.map(function nameCells(line) {
    const cells = line.split('\t');
    const namedCells: Record<string, string> = {};

    for (const [columnIndex, column] of columns.entries()) {
      // Summary lines at the end of a finance report have fewer cells than the header.
      namedCells[column] = cells[columnIndex] ?? '';
    }

    return namedCells;
  });

  return { columns, reportLines };
}
