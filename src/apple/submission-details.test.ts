import assert from 'node:assert/strict';
import test from 'node:test';

import type { AppleDocument, AppleResource } from '#src/apple/documents';
import type { AppleReleaseClient } from '#src/apple/client';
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
  editableVersion: AppleResource | null;
  appInfosDocument: AppleDocument;
  reviewDetailDocument: AppleDocument | null;
}

interface FakeAppleStore {
  client: AppleReleaseClient;
  sentRequests: SentRequest[];
  createdVersions: string[];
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
  const createdVersions: string[] = [];
  let editableVersion = storeSetup.editableVersion;
  const client: AppleReleaseClient = {
    async findApp() {
      return { id: 'app-1', attributes: {} };
    },
    async request(method: string, path: string, document?: unknown): Promise<AppleDocument> {
      const isRead = method == 'GET';

      if (!isRead) {
        sentRequests.push({ method, path, document });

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

      throw new Error(`App Store Connect GET ${path} failed (404).`);
    },
    async findBuild() {
      return null;
    },
    async getPhasedRelease() {
      return null;
    },
    async createPhasedRelease() {
      throw new Error('submission details must not create a phased release.');
    },
    async updatePhasedRelease() {
      throw new Error('submission details must not change a phased release.');
    },
    async getStoreStatus(appId, version) {
      return {
        appId,
        version,
        appStoreState: null,
        releaseType: null,
        buildNumber: null,
        buildProcessingState: null,
        reviewState: null,
        phasedReleaseState: null,
      };
    },
    async ensureVersion(_appId, versionString) {
      createdVersions.push(versionString);
      editableVersion = { id: 'version-new', attributes: { versionString } };

      return 'version-new';
    },
    async submitForReview() {
      throw new Error('submission details must not submit for review.');
    },
    async findOrCreateBundleId() {
      throw new Error('submission details must not touch bundle ids.');
    },
    async createCertificate() {
      throw new Error('submission details must not create certificates.');
    },
    async createProfile() {
      throw new Error('submission details must not create profiles.');
    },
    async findEditableVersion() {
      return editableVersion;
    },
  };

  return { client, sentRequests, createdVersions };
}

test('submission details plan lists only the fields that differ and hides the demo password', async function planSubmissionDetailChanges(): Promise<void> {
  const appleStore = createFakeAppleStore({
    editableVersion: preparingVersion,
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
    editableVersion: preparingVersion,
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
  assert.equal(appleStore.createdVersions.length, 0);
});

test('submission details apply patches an existing review detail', async function patchExistingReviewDetail(): Promise<void> {
  const appleStore = createFakeAppleStore({
    editableVersion: preparingVersion,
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

  const reviewDetailRoutes = appleStore.sentRequests.filter(
    function isReviewDetailRequest(sentRequest) {
      return sentRequest.path.includes('appStoreReviewDetails');
    },
  );

  assert.deepEqual(
    reviewDetailRoutes.map(function pickRoute(sentRequest) {
      return `${sentRequest.method} ${sentRequest.path}`;
    }),
    ['PATCH /appStoreReviewDetails/review-1'],
  );
});

test('submission details create the version first when none is open', async function createMissingVersion(): Promise<void> {
  const appleStore = createFakeAppleStore({
    editableVersion: null,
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

  assert.deepEqual(appleStore.createdVersions, ['1.0.0']);

  const reviewDetailRequest = appleStore.sentRequests.at(-1);

  assert.ok(JSON.stringify(reviewDetailRequest?.document).includes('version-new'));
});

test('submission details block changes while another version is open', async function blockOtherVersion(): Promise<void> {
  const appleStore = createFakeAppleStore({
    editableVersion: {
      id: 'version-2',
      attributes: { versionString: '2.0.0', appStoreState: 'PREPARE_FOR_SUBMISSION' },
    },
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
    editableVersion: preparingVersion,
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
    editableVersion: preparingVersion,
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
