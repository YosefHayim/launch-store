// TestFlight for the build launch.config.ts names: what testers should try per locale,
// the beta groups that get the build, beta review, and the feedback testers send back.

import { listBetaGroupIds } from '#src/apple/testflight/groups';
import { saveAppleLocalization } from '#src/apple/connection/localizations';
import {
  mapByAttribute,
  pickAttribute,
  pickCreatedResource,
  pickResources,
  type AppleResource,
} from '#src/apple/connection/documents';
import { type AppleRequestClient, listAllAppleResources } from '#src/apple/connection/client';
import {
  requireFields,
  requireKnownFields,
  requireString,
  requireStringList,
} from '#src/unknown-fields';

const TESTFLIGHT_LABEL = 'ios.testflight';

/** A build has one "what to test" note per locale, far fewer than this. */
const WHAT_TO_TEST_PAGE_SIZE = 50;

export interface TestFlightSettings {
  /** What testers should try in this build, per locale such as en-US. */
  whatToTest?: Record<string, string>;
  /** Beta group names that get the build when it is submitted. */
  groups?: string[];
}

export interface TestFlightStatus {
  buildId: string;
  /** WAITING_FOR_REVIEW, IN_REVIEW, REJECTED, or APPROVED; null before submission. */
  betaReviewState: string | null;
  submittedAt: string | null;
  whatToTest: Record<string, string>;
}

export interface TestFlightSubmission {
  buildId: string;
  updatedWhatToTestLocales: string[];
  addedGroupNames: string[];
  betaReviewState: string | null;
  isAlreadySubmitted: boolean;
}

export function parseTestFlightSettings(candidate: unknown): TestFlightSettings | undefined {
  if (candidate == null) {
    return undefined;
  }

  const fields = requireKnownFields(candidate, ['whatToTest', 'groups'], TESTFLIGHT_LABEL);
  const testflightSettings: TestFlightSettings = {};

  if (fields['whatToTest'] != null) {
    testflightSettings.whatToTest = requireWhatToTest(fields['whatToTest']);
  }

  if (fields['groups'] != null) {
    testflightSettings.groups = requireStringList(fields['groups'], `${TESTFLIGHT_LABEL}.groups`);
  }

  return testflightSettings;
}

function requireWhatToTest(candidate: unknown): Record<string, string> {
  const label = `${TESTFLIGHT_LABEL}.whatToTest`;
  const notesByLocale = requireFields(candidate, label);
  const whatToTest: Record<string, string> = {};

  for (const locale of Object.keys(notesByLocale)) {
    whatToTest[locale] = requireString(notesByLocale, locale, `${label}.${locale}`);
  }

  return whatToTest;
}

/** Beta review state and the live "what to test" notes of one build. */
export async function getTestFlightStatus(
  client: AppleRequestClient,
  buildId: string,
): Promise<TestFlightStatus> {
  const [betaReviewSubmission, liveLocalizations] = await Promise.all([
    findBetaReviewSubmission(client, buildId),
    listBetaBuildLocalizations(client, buildId),
  ]);
  const whatToTest: Record<string, string> = {};

  for (const [locale, liveLocalization] of liveLocalizations) {
    const notes = pickAttribute(liveLocalization, 'whatsNew');

    if (notes != null) {
      whatToTest[locale] = notes;
    }
  }

  return {
    buildId,
    betaReviewState: pickAttribute(betaReviewSubmission, 'betaReviewState'),
    submittedAt: pickAttribute(betaReviewSubmission, 'submittedDate'),
    whatToTest,
  };
}

interface SubmitToTestFlightOptions {
  client: AppleRequestClient;
  appId: string;
  buildId: string;
  testflightSettings: TestFlightSettings | undefined;
}

/**
 * Sets "what to test", adds the build to the named groups, and sends it to beta review.
 * Every group is looked up first, so a missing group stops before any write.
 */
export async function submitToTestFlight({
  client,
  appId,
  buildId,
  testflightSettings,
}: SubmitToTestFlightOptions): Promise<TestFlightSubmission> {
  const plannedGroupNames = testflightSettings?.groups;
  let addedGroupNames: string[] = [];
  let groupIds: string[] = [];

  if (plannedGroupNames != null) {
    groupIds = await findBetaGroupIds(client, appId, plannedGroupNames);
    addedGroupNames = plannedGroupNames;
  }

  const whatToTest = testflightSettings?.whatToTest;
  let updatedWhatToTestLocales: string[] = [];

  if (whatToTest != null) {
    updatedWhatToTestLocales = await updateWhatToTest(client, buildId, whatToTest);
  }

  for (const groupId of groupIds) {
    // biome-ignore lint/performance/noAwaitInLoops: one group at a time, so a failure stops at a known group.
    await addBuildToBetaGroup(client, groupId, buildId);
  }

  const existingSubmission = await findBetaReviewSubmission(client, buildId);
  const isAlreadySubmitted = existingSubmission != null;

  if (isAlreadySubmitted) {
    return {
      buildId,
      updatedWhatToTestLocales,
      addedGroupNames,
      betaReviewState: pickAttribute(existingSubmission, 'betaReviewState'),
      isAlreadySubmitted,
    };
  }

  const createdSubmission = await createBetaReviewSubmission(client, buildId);

  return {
    buildId,
    updatedWhatToTestLocales,
    addedGroupNames,
    betaReviewState: pickAttribute(createdSubmission, 'betaReviewState'),
    isAlreadySubmitted,
  };
}

async function findBetaGroupIds(
  client: AppleRequestClient,
  appId: string,
  groupNames: string[],
): Promise<string[]> {
  const groupIdsByName = await listBetaGroupIds(client, appId);

  return groupNames.map(function requireGroupId(groupName) {
    const groupId = groupIdsByName.get(groupName);

    if (groupId == null) {
      throw new Error(
        `TestFlight group ${groupName} does not exist. Add it to ios.testers and run launch sync, or create it in App Store Connect.`,
      );
    }

    return groupId;
  });
}

/**
 * Returns the locales whose note was created or changed.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-betabuildlocalizations
 * @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-betabuildlocalizations-_id_
 */
async function updateWhatToTest(
  client: AppleRequestClient,
  buildId: string,
  whatToTest: Record<string, string>,
): Promise<string[]> {
  const liveLocalizations = await listBetaBuildLocalizations(client, buildId);
  const updatedLocales: string[] = [];

  for (const [locale, plannedNotes] of Object.entries(whatToTest)) {
    const liveLocalization = liveLocalizations.get(locale) ?? null;

    if (pickAttribute(liveLocalization, 'whatsNew') == plannedNotes) {
      continue;
    }

    // biome-ignore lint/performance/noAwaitInLoops: one locale at a time, so a failure stops at a known locale.
    await saveAppleLocalization(client, {
      type: 'betaBuildLocalizations',
      locale,
      liveLocalization,
      attributes: { whatsNew: plannedNotes },
      parent: { relationshipName: 'build', type: 'builds', id: buildId },
    });
    updatedLocales.push(locale);
  }

  return updatedLocales;
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-builds-_id_-betabuildlocalizations */
async function listBetaBuildLocalizations(
  client: AppleRequestClient,
  buildId: string,
): Promise<Map<string, AppleResource>> {
  const listedLocalizations = await listAllAppleResources(
    client,
    `/builds/${buildId}/betaBuildLocalizations?fields[betaBuildLocalizations]=locale,whatsNew&limit=${WHAT_TO_TEST_PAGE_SIZE}`,
  );

  return mapByAttribute(listedLocalizations, 'locale');
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-betagroups-_id_-relationships-builds */
async function addBuildToBetaGroup(
  client: AppleRequestClient,
  groupId: string,
  buildId: string,
): Promise<void> {
  await client.request('POST', `/betaGroups/${groupId}/relationships/builds`, {
    data: [{ type: 'builds', id: buildId }],
  });
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-betaappreviewsubmissions */
async function findBetaReviewSubmission(
  client: AppleRequestClient,
  buildId: string,
): Promise<AppleResource | null> {
  const submissionsDocument = await client.request(
    'GET',
    `/betaAppReviewSubmissions?filter[build]=${buildId}&fields[betaAppReviewSubmissions]=betaReviewState,submittedDate&limit=1`,
  );

  return pickResources(submissionsDocument)[0] ?? null;
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-betaappreviewsubmissions */
async function createBetaReviewSubmission(
  client: AppleRequestClient,
  buildId: string,
): Promise<AppleResource> {
  const submissionDocument = await client.request('POST', '/betaAppReviewSubmissions', {
    data: {
      type: 'betaAppReviewSubmissions',
      relationships: { build: { data: { type: 'builds', id: buildId } } },
    },
  });

  return pickCreatedResource(submissionDocument);
}
