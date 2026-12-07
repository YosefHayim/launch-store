// Google Play vitals: the daily crash rate and ANR rate from the Play Developer
// Reporting API, for the last days Play has finished counting. Read only.
// The service account needs "View app information (read-only)" in Play Console.

import { auth } from '@googleapis/androidpublisher';

import { parseServiceAccountKey } from '#src/google-play/play-releases';
import { pickFields, pickString, requireFields } from '#src/unknown-fields';

/** @see https://developers.google.com/play/developer/reporting/reference/rest */
const PLAY_REPORTING_URL = 'https://playdeveloperreporting.googleapis.com/v1beta1';

/** How many days of vitals one report covers; Play Console shows 28 days too. */
export const PLAY_VITALS_DAYS = 28;

const DAY_MILLISECONDS = 24 * 60 * 60 * 1000;

/** The calls launch makes; the signed-in GoogleAuth client has this shape. */
export interface PlayVitalsClient {
  request(reportingRequest: {
    url: string;
    method: 'GET' | 'POST';
    data?: object;
  }): Promise<{ data: unknown }>;
}

/** One day of a crash or ANR metric set. Rates are fractions, such as 0.0012. */
export interface PlayDailyRate {
  date: string;
  rate: number | null;
  userPerceivedRate: number | null;
  distinctUsers: number | null;
}

export interface PlayVitals {
  crashes: PlayDailyRate[];
  anrs: PlayDailyRate[];
}

interface PlayMetricSet {
  name: 'crashRateMetricSet' | 'anrRateMetricSet';
  rateMetric: string;
  userPerceivedRateMetric: string;
}

/** @see https://developers.google.com/play/developer/reporting/reference/rest/v1beta1/vitals.crashrate */
const crashRateMetricSet: PlayMetricSet = {
  name: 'crashRateMetricSet',
  rateMetric: 'crashRate',
  userPerceivedRateMetric: 'userPerceivedCrashRate',
};

/** @see https://developers.google.com/play/developer/reporting/reference/rest/v1beta1/vitals.anrrate */
const anrRateMetricSet: PlayMetricSet = {
  name: 'anrRateMetricSet',
  rateMetric: 'anrRate',
  userPerceivedRateMetric: 'userPerceivedAnrRate',
};

/** A calendar day in the metric set's time zone, as the API sends and takes it. */
interface PlayCalendarDay {
  year: number;
  month: number;
  day: number;
  timeZone: { id: string };
}

export function createPlayVitalsClient(serviceAccountKey: string): PlayVitalsClient {
  return new auth.GoogleAuth({
    credentials: parseServiceAccountKey(serviceAccountKey),
    scopes: ['https://www.googleapis.com/auth/playdeveloperreporting'],
  });
}

export async function getPlayVitals(
  client: PlayVitalsClient,
  packageName: string,
): Promise<PlayVitals> {
  const crashes = await listDailyRates(client, packageName, crashRateMetricSet);
  const anrs = await listDailyRates(client, packageName, anrRateMetricSet);

  return { crashes, anrs };
}

/**
 * Asks for the last finished day, then one row per day before it.
 * @see https://developers.google.com/play/developer/reporting/reference/rest/v1beta1/vitals.crashrate/get
 * @see https://developers.google.com/play/developer/reporting/reference/rest/v1beta1/vitals.crashrate/query
 */
async function listDailyRates(
  client: PlayVitalsClient,
  packageName: string,
  metricSet: PlayMetricSet,
): Promise<PlayDailyRate[]> {
  const metricSetUrl = `${PLAY_REPORTING_URL}/apps/${encodeURIComponent(packageName)}/${metricSet.name}`;
  const freshnessReply = await client.request({ url: metricSetUrl, method: 'GET' });
  const endDay = findLatestDailyEnd(freshnessReply.data, metricSet.name);
  const hasNoFinishedDay = endDay == null;

  if (hasNoFinishedDay) {
    return [];
  }

  const queryReply = await client.request({
    url: `${metricSetUrl}:query`,
    method: 'POST',
    data: {
      timelineSpec: {
        aggregationPeriod: 'DAILY',
        startTime: subtractDays(endDay, PLAY_VITALS_DAYS),
        endTime: endDay,
      },
      metrics: [metricSet.rateMetric, metricSet.userPerceivedRateMetric, 'distinctUsers'],
      pageSize: PLAY_VITALS_DAYS,
    },
  });
  const metricDays = pickList(pickFields(queryReply.data)?.['rows']);

  return metricDays.map(function createDailyRate(metricDay) {
    const metricDayFields = requireFields(metricDay, `Play ${metricSet.name} row`);

    return {
      date: pickStartDate(metricDayFields['startTime']),
      rate: pickMetric(metricDayFields['metrics'], metricSet.rateMetric),
      userPerceivedRate: pickMetric(metricDayFields['metrics'], metricSet.userPerceivedRateMetric),
      distinctUsers: pickMetric(metricDayFields['metrics'], 'distinctUsers'),
    };
  });
}

/** The exclusive end of the newest daily data, which the query takes as its end time. */
function findLatestDailyEnd(
  freshnessDocument: unknown,
  metricSetName: string,
): PlayCalendarDay | null {
  const freshnessDetails = pickFields(pickFields(freshnessDocument)?.['freshnessInfo']);
  const freshnesses = pickList(freshnessDetails?.['freshnesses']);
  const dailyFreshness = freshnesses.find(function isDailyFreshness(freshness) {
    return pickFields(freshness)?.['aggregationPeriod'] == 'DAILY';
  });
  const latestEndTime = pickFields(pickFields(dailyFreshness)?.['latestEndTime']);
  const hasNoLatestEndTime = latestEndTime == null;

  if (hasNoLatestEndTime) {
    return null;
  }

  const year = latestEndTime['year'];
  const month = latestEndTime['month'];
  const day = latestEndTime['day'];
  const timeZoneId = pickFields(latestEndTime['timeZone'])?.['id'];
  const hasWholeDay =
    typeof year == 'number' &&
    typeof month == 'number' &&
    typeof day == 'number' &&
    typeof timeZoneId == 'string';

  if (!hasWholeDay) {
    throw new Error(`Play sent no whole daily end date for ${metricSetName}.`);
  }

  return { year, month, day, timeZone: { id: timeZoneId } };
}

function subtractDays(calendarDay: PlayCalendarDay, dayCount: number): PlayCalendarDay {
  // Date.UTC moves across month and year ends, and UTC has no daylight saving gaps.
  const startDate = new Date(
    Date.UTC(calendarDay.year, calendarDay.month - 1, calendarDay.day) -
      dayCount * DAY_MILLISECONDS,
  );

  return {
    year: startDate.getUTCFullYear(),
    month: startDate.getUTCMonth() + 1,
    day: startDate.getUTCDate(),
    timeZone: calendarDay.timeZone,
  };
}

function pickStartDate(startTime: unknown): string {
  const startFields = requireFields(startTime, 'Play vitals row start time');
  const datePieces = [startFields['year'], startFields['month'], startFields['day']].map(
    function padDatePiece(datePiece) {
      return String(datePiece).padStart(2, '0');
    },
  );

  return datePieces.join('-');
}

/**
 * A metric the row does not carry stays null.
 * @see https://developers.google.com/play/developer/reporting/reference/rest/v1beta1/vitals.crashrate/query
 */
function pickMetric(reportedMetrics: unknown, metricName: string): number | null {
  const namedMetric = pickList(reportedMetrics).find(function isNamedMetric(reportedMetric) {
    return pickFields(reportedMetric)?.['metric'] == metricName;
  });
  const metricDecimal = pickFields(pickFields(namedMetric)?.['decimalValue']);
  const hasNoMetricDecimal = metricDecimal == null;

  if (hasNoMetricDecimal) {
    return null;
  }

  const decimalDigits = pickString(metricDecimal, 'value');
  const isEmptyDecimal = decimalDigits == null;

  // JSON leaves out an empty decimal string, and the Decimal type reads it as 0.
  if (isEmptyDecimal) {
    return 0;
  }

  return Number(decimalDigits);
}

function pickList(candidate: unknown): unknown[] {
  const isList = Array.isArray(candidate);

  if (isList) {
    return candidate;
  }

  return [];
}
