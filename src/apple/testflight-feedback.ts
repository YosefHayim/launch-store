import {
  pickAttribute,
  pickResources,
  pickSingleResource,
  type AppleResource,
} from '#src/apple/connection/documents';
import { pickFields, pickString } from '#src/unknown-fields';
import type { AppleRequestClient } from '#src/apple/connection/client';

/** Newest tester feedback launch shows from each feedback list. */
const BETA_FEEDBACK_PAGE_SIZE = 50;

export interface BetaFeedback {
  id: string;
  kind: 'screenshot' | 'crash';
  createdAt: string | null;
  comment: string | null;
  tester: BetaFeedbackTester;
  screenshotUrls: string[];
}

interface BetaFeedbackTester {
  email: string | null;
  deviceModel: string | null;
  osVersion: string | null;
}

/** Screenshot and crash feedback from testers, newest first. */
export async function listBetaFeedback(
  client: AppleRequestClient,
  appId: string,
): Promise<BetaFeedback[]> {
  const [screenshotFeedback, crashFeedback] = await Promise.all([
    listScreenshotFeedback(client, appId),
    listCrashFeedback(client, appId),
  ]);

  return [...screenshotFeedback, ...crashFeedback].sort(
    function compareNewestFirst(firstFeedback, secondFeedback) {
      // Local consts let TypeScript narrow each date through the named check below.
      const firstCreatedAt = firstFeedback.createdAt;
      const secondCreatedAt = secondFeedback.createdAt;
      const hasBothDates = firstCreatedAt != null && secondCreatedAt != null;

      if (!hasBothDates) {
        return 0;
      }

      return secondCreatedAt.localeCompare(firstCreatedAt);
    },
  );
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-betafeedbackcrashsubmissions-_id_-crashlog */
export async function getBetaCrashLog(
  client: AppleRequestClient,
  feedbackId: string,
): Promise<string> {
  const crashLogDocument = await client.request(
    'GET',
    `/betaFeedbackCrashSubmissions/${encodeURIComponent(feedbackId)}/crashLog?fields[betaCrashLogs]=logText`,
  );
  const crashLog = pickAttribute(pickSingleResource(crashLogDocument), 'logText');

  if (crashLog == null) {
    throw new Error(`TestFlight feedback ${feedbackId} has no crash log.`);
  }

  return crashLog;
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-betafeedbackscreenshotsubmissions */
async function listScreenshotFeedback(
  client: AppleRequestClient,
  appId: string,
): Promise<BetaFeedback[]> {
  const feedbackDocument = await client.request(
    'GET',
    `/apps/${appId}/betaFeedbackScreenshotSubmissions?fields[betaFeedbackScreenshotSubmissions]=createdDate,comment,email,deviceModel,osVersion,screenshots&sort=-createdDate&limit=${BETA_FEEDBACK_PAGE_SIZE}`,
  );

  return pickResources(feedbackDocument).map(function pickScreenshotFeedback(feedbackResource) {
    return {
      id: feedbackResource.id,
      kind: 'screenshot',
      createdAt: pickAttribute(feedbackResource, 'createdDate'),
      comment: pickAttribute(feedbackResource, 'comment'),
      tester: pickFeedbackTester(feedbackResource),
      screenshotUrls: listScreenshotUrls(feedbackResource),
    };
  });
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-betafeedbackcrashsubmissions */
async function listCrashFeedback(
  client: AppleRequestClient,
  appId: string,
): Promise<BetaFeedback[]> {
  const feedbackDocument = await client.request(
    'GET',
    `/apps/${appId}/betaFeedbackCrashSubmissions?fields[betaFeedbackCrashSubmissions]=createdDate,comment,email,deviceModel,osVersion&sort=-createdDate&limit=${BETA_FEEDBACK_PAGE_SIZE}`,
  );

  return pickResources(feedbackDocument).map(function pickCrashFeedback(feedbackResource) {
    return {
      id: feedbackResource.id,
      kind: 'crash',
      createdAt: pickAttribute(feedbackResource, 'createdDate'),
      comment: pickAttribute(feedbackResource, 'comment'),
      tester: pickFeedbackTester(feedbackResource),
      screenshotUrls: [],
    };
  });
}

function pickFeedbackTester(feedbackResource: AppleResource): BetaFeedbackTester {
  return {
    email: pickAttribute(feedbackResource, 'email'),
    deviceModel: pickAttribute(feedbackResource, 'deviceModel'),
    osVersion: pickAttribute(feedbackResource, 'osVersion'),
  };
}

function listScreenshotUrls(feedbackResource: AppleResource): string[] {
  const screenshots = feedbackResource.attributes?.['screenshots'];

  if (!Array.isArray(screenshots)) {
    return [];
  }

  const screenshotCandidates: unknown[] = screenshots;
  const screenshotUrls: string[] = [];

  for (const screenshotCandidate of screenshotCandidates) {
    const screenshotFields = pickFields(screenshotCandidate);

    if (screenshotFields == null) {
      continue;
    }

    const screenshotUrl = pickString(screenshotFields, 'url');

    if (screenshotUrl != null) {
      screenshotUrls.push(screenshotUrl);
    }
  }

  return screenshotUrls;
}
