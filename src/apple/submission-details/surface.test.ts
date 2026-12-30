import assert from 'node:assert/strict';
import test from 'node:test';

import { createDemoAppStore } from '#src/apple/connection/apple-api.fake';
import type { AppleDocument, AppleResource } from '#src/apple/connection/documents';
import { type AppleRequestClient, AppleRequestError } from '#src/apple/connection/client';
import type { LaunchSettings } from '#src/settings/launch-settings';
import { createFakeStoreAccess } from '#src/store-sync/store-access.fake';
import { parseSubmissionDetails } from '#src/apple/submission-details/settings';
import { submissionDetailsSurface } from '#src/apple/submission-details/surface';

interface SentRequest {
  method: string;
  path: string;
  document: unknown;
}

interface AppleStoreSetup {
  versions: AppleResource[];
  appInfosDocument: AppleDocument;
  reviewDetailDocument: AppleDocument | null;
}

interface FakeAppleStore {
  client: AppleRequestClient;
  sentRequests: SentRequest[];
}

const settings: LaunchSettings = {
  name: 'Demo',
  projectPath: '.',
  ios: {
    name: 'Demo',
    bundleId: 'com.demo.app',
    version: '1.0.0',
    buildNumber: 1,
    scheme: 'Demo',
    projectPath: '.',
    submissionDetails: {
      ageRating: { gambling: false, violenceCartoonOrFantasy: 'INFREQUENT_OR_MILD' },
      categories: { primary: 'GAMES', primarySubcategories: ['GAMES_PUZZLE'] },
      reviewContact: {
        firstName: 'Dana',
        lastName: 'Levi',
        phone: '+1 555 0100',
        email: 'review@demo.app',
      },
      demoAccount: { required: true, name: 'reviewer@demo.app' },
      reviewNotes: 'Sign in with the demo account.',
    },
  },
};

const editableAppInfosDocument: AppleDocument = {
  data: [
    {
      type: 'appInfos',
      id: 'info-live',
      attributes: { state: 'READY_FOR_DISTRIBUTION' },
      relationships: {},
    },
    {
      type: 'appInfos',
      id: 'info-1',
      attributes: { state: 'PREPARE_FOR_SUBMISSION' },
      relationships: {
        ageRatingDeclaration: { data: { type: 'ageRatingDeclarations', id: 'age-1' } },
        primaryCategory: { data: { type: 'appCategories', id: 'GAMES' } },
        primarySubcategoryOne: { data: { type: 'appCategories', id: 'GAMES_ACTION' } },
      },
    },
  ],
  included: [
    {
      type: 'ageRatingDeclarations',
      id: 'age-1',
      attributes: { gambling: false, violenceCartoonOrFantasy: 'NONE' },
    },
  ],
};

const preparingVersion: AppleResource = {
  id: 'version-1',
  attributes: { versionString: '1.0.0', appStoreState: 'PREPARE_FOR_SUBMISSION' },
};

function createFakeAppleStore(storeSetup: AppleStoreSetup): FakeAppleStore {
  const sentRequests: SentRequest[] = [];
  const client = createDemoAppStore({
    versions: storeSetup.versions,
    async request(method: string, path: string, document?: unknown): Promise<AppleDocument> {
      const isRead = method == 'GET';

      if (!isRead) {
        sentRequests.push({ method, path, document });

        if (path == '/appStoreVersions') {
          return { data: { type: 'appStoreVersions', id: 'version-new', attributes: {} } };
        }

        return { data: { type: 'stored', id: 'stored-1', attributes: {} } };
      }

      const isAppInfoList = path.startsWith('/apps/app-1/appInfos');

      if (isAppInfoList) {
        return storeSetup.appInfosDocument;
      }

      const isReviewDetailRead = path.endsWith('/appStoreReviewDetail');
      const reviewDetailDocument = storeSetup.reviewDetailDocument;

      if (isReviewDetailRead && reviewDetailDocument != null) {
        return reviewDetailDocument;
      }

      throw new AppleRequestError(`App Store Connect GET ${path} failed (404).`, 404);
    },
  });

  return { client, sentRequests };
}

test('submission details plan lists only the fields that differ and hides the demo password', async function planSubmissionDetailChanges(): Promise<void> {
  const appleStore = createFakeAppleStore({
    versions: [preparingVersion],
    appInfosDocument: editableAppInfosDocument,
    reviewDetailDocument: null,
  });
  const surfacePlan = await submissionDetailsSurface.planChanges(
    settings,
    createFakeStoreAccess({
      appleClient: appleStore.client,
      demoAccountPassword: 'secret-password',
    }),
  );

  assert.ok(surfacePlan != null);
  assert.deepEqual(surfacePlan.manualBlockers, []);
  assert.deepEqual(
    surfacePlan.changes.map(function pickField(change) {
      return change.field;
    }),
    [
      'ageRating.violenceCartoonOrFantasy',
      'categories.primarySubcategoryOne',
      'reviewDetail.contactFirstName',
      'reviewDetail.contactLastName',
      'reviewDetail.contactPhone',
      'reviewDetail.contactEmail',
      'reviewDetail.demoAccountRequired',
      'reviewDetail.demoAccountName',
      'reviewDetail.demoAccountPassword',
      'reviewDetail.notes',
    ],
  );

  const passwordChange = surfacePlan.changes.find(function isPasswordChange(change) {
    return change.field == 'reviewDetail.demoAccountPassword';
  });

  assert.deepEqual(passwordChange, {
    field: 'reviewDetail.demoAccountPassword',
    live: null,
    planned: '(hidden)',
  });
  // Matches the demo account password, which the plan must hide.
  assert.doesNotMatch(JSON.stringify(surfacePlan.changes), /secret-password/);
  assert.deepEqual(appleStore.sentRequests, []);
});

test('submission details apply patches the age rating and categories and creates the review detail', async function applySubmissionDetailChanges(): Promise<void> {
  const appleStore = createFakeAppleStore({
    versions: [preparingVersion],
    appInfosDocument: editableAppInfosDocument,
    reviewDetailDocument: null,
  });
  const surfacePlan = await submissionDetailsSurface.planChanges(
    settings,
    createFakeStoreAccess({
      appleClient: appleStore.client,
      demoAccountPassword: 'secret-password',
    }),
  );

  assert.ok(surfacePlan != null);
  await surfacePlan.applyChanges();

  assert.deepEqual(
    appleStore.sentRequests.map(function pickRoute(sentRequest) {
      return `${sentRequest.method} ${sentRequest.path}`;
    }),
    ['PATCH /ageRatingDeclarations/age-1', 'PATCH /appInfos/info-1', 'POST /appStoreReviewDetails'],
  );

  const reviewDetailRequest = appleStore.sentRequests[2];

  assert.deepEqual(reviewDetailRequest?.document, {
    data: {
      type: 'appStoreReviewDetails',
      attributes: {
        contactFirstName: 'Dana',
        contactLastName: 'Levi',
        contactPhone: '+1 555 0100',
        contactEmail: 'review@demo.app',
        demoAccountRequired: true,
        demoAccountName: 'reviewer@demo.app',
        demoAccountPassword: 'secret-password',
        notes: 'Sign in with the demo account.',
      },
      relationships: { appStoreVersion: { data: { type: 'appStoreVersions', id: 'version-1' } } },
    },
  });
});

test('submission details apply patches an existing review detail', async function patchExistingReviewDetail(): Promise<void> {
  const appleStore = createFakeAppleStore({
    versions: [preparingVersion],
    appInfosDocument: editableAppInfosDocument,
    reviewDetailDocument: {
      data: { type: 'appStoreReviewDetails', id: 'review-1', attributes: { notes: 'Old notes.' } },
    },
  });
  const surfacePlan = await submissionDetailsSurface.planChanges(
    settings,
    createFakeStoreAccess({
      appleClient: appleStore.client,
      demoAccountPassword: 'secret-password',
    }),
  );

  assert.ok(surfacePlan != null);
  await surfacePlan.applyChanges();

  assert.deepEqual(
    appleStore.sentRequests.map(function pickRoute(sentRequest) {
      return `${sentRequest.method} ${sentRequest.path}`;
    }),
    [
      'PATCH /ageRatingDeclarations/age-1',
      'PATCH /appInfos/info-1',
      'PATCH /appStoreReviewDetails/review-1',
    ],
  );
});

test('submission details create the version first when none is open', async function createMissingVersion(): Promise<void> {
  const appleStore = createFakeAppleStore({
    versions: [],
    appInfosDocument: editableAppInfosDocument,
    reviewDetailDocument: null,
  });
  const surfacePlan = await submissionDetailsSurface.planChanges(
    settings,
    createFakeStoreAccess({
      appleClient: appleStore.client,
      demoAccountPassword: 'secret-password',
    }),
  );

  assert.ok(surfacePlan != null);
  assert.deepEqual(surfacePlan.changes[0], {
    field: 'appStoreVersion',
    live: null,
    planned: '1.0.0',
  });

  await surfacePlan.applyChanges();

  assert.deepEqual(
    appleStore.sentRequests.map(function pickRoute(sentRequest) {
      return `${sentRequest.method} ${sentRequest.path}`;
    }),
    [
      'POST /appStoreVersions',
      'PATCH /appStoreVersions/version-new',
      'PATCH /ageRatingDeclarations/age-1',
      'PATCH /appInfos/info-1',
      'POST /appStoreReviewDetails',
    ],
  );
  assert.deepEqual(appleStore.sentRequests[0], {
    method: 'POST',
    path: '/appStoreVersions',
    document: {
      data: {
        type: 'appStoreVersions',
        attributes: {
          platform: 'IOS',
          versionString: '1.0.0',
          releaseType: 'AFTER_APPROVAL',
        },
        relationships: { app: { data: { type: 'apps', id: 'app-1' } } },
      },
    },
  });

  const reviewDetailRequest = appleStore.sentRequests.at(-1);

  assert.ok(JSON.stringify(reviewDetailRequest?.document).includes('version-new'));
});

test('the age rating and categories stay as they are when Apple has no editable app info', async function stopWithoutEditableAppInfo(): Promise<void> {
  const appleStore = createFakeAppleStore({
    versions: [],
    appInfosDocument: {
      data: [
        { type: 'appInfos', id: 'info-live', attributes: { state: 'READY_FOR_DISTRIBUTION' } },
      ],
    },
    reviewDetailDocument: null,
  });
  const surfacePlan = await submissionDetailsSurface.planChanges(
    settings,
    createFakeStoreAccess({
      appleClient: appleStore.client,
      demoAccountPassword: 'secret-password',
    }),
  );

  assert.ok(surfacePlan != null);
  await assert.rejects(surfacePlan.applyChanges(), {
    message:
      'App Store Connect has no editable app info. Create a new version, then run launch sync again.',
  });

  const changedPaths = appleStore.sentRequests.map(function pickPath(sentRequest) {
    return sentRequest.path;
  });

  assert.deepEqual(changedPaths, ['/appStoreVersions', '/appStoreVersions/version-new']);
});

test('submission details block changes while another version is open', async function blockOtherVersion(): Promise<void> {
  const appleStore = createFakeAppleStore({
    versions: [
      {
        id: 'version-2',
        attributes: { versionString: '2.0.0', appStoreState: 'PREPARE_FOR_SUBMISSION' },
      },
    ],
    appInfosDocument: editableAppInfosDocument,
    reviewDetailDocument: null,
  });
  const surfacePlan = await submissionDetailsSurface.planChanges(
    settings,
    createFakeStoreAccess({
      appleClient: appleStore.client,
      demoAccountPassword: 'secret-password',
    }),
  );

  assert.ok(surfacePlan != null);
  assert.deepEqual(
    surfacePlan.manualBlockers.map(function pickCode(blocker) {
      return blocker.code;
    }),
    ['APPLE_VERSION_MISMATCH'],
  );
});

test('submission details plan is null when the settings declare none', async function skipUndeclaredSurface(): Promise<void> {
  const appleStore = createFakeAppleStore({
    versions: [preparingVersion],
    appInfosDocument: editableAppInfosDocument,
    reviewDetailDocument: null,
  });
  const settingsWithoutDetails: LaunchSettings = { name: 'Demo', projectPath: '.' };
  const surfacePlan = await submissionDetailsSurface.planChanges(
    settingsWithoutDetails,
    createFakeStoreAccess({ appleClient: appleStore.client }),
  );

  assert.equal(surfacePlan, null);
});

test('submission details fail when the required demo password is missing', async function rejectMissingDemoPassword(): Promise<void> {
  const appleStore = createFakeAppleStore({
    versions: [preparingVersion],
    appInfosDocument: editableAppInfosDocument,
    reviewDetailDocument: null,
  });

  await assert.rejects(
    function planWithoutPassword() {
      return submissionDetailsSurface.planChanges(
        settings,
        createFakeStoreAccess({ appleClient: appleStore.client }),
      );
    },
    {
      message:
        'No demo account password for com.demo.app. Set LAUNCH_APPLE_DEMO_ACCOUNT_PASSWORD, or save it in the keychain as apple:demo-account-password:com.demo.app.',
    },
  );
});

test('parseSubmissionDetails rejects an unknown age rating question', function rejectUnknownQuestion(): void {
  assert.throws(
    function parseUnknownQuestion() {
      parseSubmissionDetails({ ageRating: { dragons: true } });
    },
    { message: 'ios.submissionDetails.ageRating.dragons is not an App Store age rating question.' },
  );
});

test('parseSubmissionDetails rejects a demo password in the settings file', function rejectDemoPasswordInSettings(): void {
  assert.throws(
    function parsePasswordInSettings() {
      parseSubmissionDetails({ demoAccount: { required: true, name: 'a', password: 'b' } });
    },
    {
      message:
        'ios.submissionDetails.demoAccount.password must not be in launch.config.ts. Set LAUNCH_APPLE_DEMO_ACCOUNT_PASSWORD or save it in the keychain.',
    },
  );
});

test('parseSubmissionDetails rejects a frequency outside the list', function rejectUnknownFrequency(): void {
  assert.throws(
    function parseUnknownFrequency() {
      parseSubmissionDetails({ ageRating: { violenceCartoonOrFantasy: 'SOMETIMES' } });
    },
    {
      message:
        'ios.submissionDetails.ageRating.violenceCartoonOrFantasy must be one of: NONE, INFREQUENT_OR_MILD, FREQUENT_OR_INTENSE, INFREQUENT, FREQUENT.',
    },
  );
});
