import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock, type Mock } from 'node:test';

import { createAppleReply, createTestAppleCredentials } from '#src/apple/connection/apple-api.fake';
import type { CommandRunner } from '#src/command-runner';
import type { PlayEditClient } from '#src/google-play/client';
import { runDoctor, type DoctorCheck } from '#src/preflight/doctor';
import { listManualBlockers } from '#src/preflight/manual-blockers';
import type { LaunchSettings } from '#src/settings/launch-settings';

const iosSettings: LaunchSettings = {
  name: 'Demo',
  projectPath: '.',
  ios: {
    name: 'Demo',
    bundleId: 'com.demo.app',
    version: '1.1.0',
    buildNumber: 4,
    scheme: 'Demo',
    projectPath: '.',
  },
};

const androidSettings: LaunchSettings = {
  name: 'Demo',
  projectPath: '.',
  android: {
    name: 'Demo',
    packageName: 'com.demo.app',
    version: '1.1.0',
    versionCode: 4,
    track: 'internal',
    projectPath: '.',
  },
};

const READINESS_CODES = new Set([
  'apple.version',
  'apple.privacy',
  'apple.copyright',
  'apple.demoAccount',
  'apple.screenshots',
  'apple.ageRating',
  'apple.exportCompliance',
  'apple.distributionCertificate',
  'apple.products',
  'google.firstUpload',
]);

/** App Store Connect documents for an app whose next version is ready for review. */
function createReadyAppleDocuments(): Map<string, unknown> {
  return new Map<string, unknown>([
    ['/apps', { data: [{ type: 'apps', id: 'app-1', attributes: { bundleId: 'com.demo.app' } }] }],
    [
      '/apps/app-1/appStoreVersions',
      {
        data: [
          {
            type: 'appStoreVersions',
            id: 'version-2',
            attributes: {
              versionString: '1.1.0',
              appStoreState: 'PREPARE_FOR_SUBMISSION',
              copyright: '2026 Demo Inc.',
            },
          },
          {
            type: 'appStoreVersions',
            id: 'version-1',
            attributes: { versionString: '1.0.0', appStoreState: 'READY_FOR_SALE' },
          },
        ],
      },
    ],
    [
      '/builds',
      {
        data: [
          {
            type: 'builds',
            id: 'build-4',
            attributes: { version: '4', usesNonExemptEncryption: false },
          },
        ],
      },
    ],
    ['/apps/app-1/betaGroups', { data: [] }],
    [
      '/apps/app-1/appInfos',
      {
        data: [
          {
            type: 'appInfos',
            id: 'info-1',
            attributes: { state: 'PREPARE_FOR_SUBMISSION' },
            relationships: {
              ageRatingDeclaration: { data: { type: 'ageRatingDeclarations', id: 'age-1' } },
            },
          },
        ],
        included: [
          {
            type: 'ageRatingDeclarations',
            id: 'age-1',
            attributes: { violenceCartoonOrFantasy: 'NONE', gambling: false },
          },
        ],
      },
    ],
    [
      '/certificates',
      {
        data: [
          {
            type: 'certificates',
            id: 'certificate-1',
            attributes: {
              certificateType: 'DISTRIBUTION',
              expirationDate: '2099-01-01T00:00:00.000+0000',
            },
          },
        ],
      },
    ],
    ['/apps/app-1/inAppPurchasesV2', { data: [] }],
    ['/apps/app-1/subscriptionGroups', { data: [] }],
    [
      '/appStoreVersions/version-2/appStoreReviewDetail',
      {
        data: {
          type: 'appStoreReviewDetails',
          id: 'review-1',
          attributes: { demoAccountRequired: true, demoAccountName: 'reviewer@demo.app' },
        },
      },
    ],
    [
      '/appStoreVersions/version-2/appStoreVersionLocalizations',
      {
        data: [
          {
            type: 'appStoreVersionLocalizations',
            id: 'localization-en',
            attributes: { locale: 'en-US' },
          },
        ],
      },
    ],
    [
      '/appStoreVersionLocalizations/localization-en/placements',
      {
        data: [
          {
            type: 'appAssetLibraryPlacements',
            id: 'placement-1',
            attributes: { placementGroup: 'APP_IPHONE_67' },
          },
        ],
      },
    ],
  ]);
}

function pickCheck(checks: readonly DoctorCheck[], code: string): DoctorCheck {
  const check = checks.find(function hasCode(candidate) {
    return candidate.code == code;
  });
  const hasNoCheck = check == null;

  if (hasNoCheck) {
    throw new Error(`Doctor returned no ${code} check.`);
  }

  return check;
}

describe('runDoctor App Store readiness', function appStoreReadiness() {
  let appleDocumentsByPath: Map<string, unknown>;
  let appleFetch: Mock<typeof fetch>;
  let runner: CommandRunner;

  beforeEach(function setUpAppleStore() {
    appleDocumentsByPath = createReadyAppleDocuments();
    appleFetch = mock.fn<typeof fetch>(async function replyFromAppleStore(requestTarget) {
      const path = new URL(String(requestTarget)).pathname.replace('/v1', '');
      const document = appleDocumentsByPath.get(path);
      const isKnownPath = document != null;

      if (isKnownPath) {
        return createAppleReply(document);
      }

      return createAppleReply({ errors: [{ status: '404', detail: `No ${path}.` }] }, 404);
    });
    runner = {
      run: mock.fn<CommandRunner['run']>(async function printToolVersion() {
        return { stdout: 'Xcode 26.0', stderr: '' };
      }),
    };
  });

  afterEach(function restoreMocks() {
    mock.reset();
  });

  async function runAppleDoctor(): Promise<DoctorCheck[]> {
    return runDoctor(iosSettings, {
      runner,
      appleCredentials: createTestAppleCredentials(),
      appleFetch,
    });
  }

  it('passes every readiness check for a complete version', async function completeVersion() {
    const checks = await runAppleDoctor();

    for (const code of [
      'apple.privacy',
      'apple.copyright',
      'apple.demoAccount',
      'apple.screenshots',
      'apple.ageRating',
      'apple.exportCompliance',
      'apple.distributionCertificate',
      'apple.products',
    ]) {
      assert.equal(pickCheck(checks, code).status, 'ok', code);
    }
  });

  it('never fetches the demo account password', async function demoPasswordStaysAtApple() {
    await runAppleDoctor();

    const reviewDetailUrl = appleFetch.mock.calls
      .map(function pickRequestUrl(call) {
        return String(call.arguments[0]);
      })
      .find(function isReviewDetailRequest(url) {
        return url.includes('/appStoreReviewDetail');
      });

    assert.ok(
      reviewDetailUrl?.includes(
        'fields[appStoreReviewDetails]=demoAccountRequired,demoAccountName',
      ),
    );
  });

  it('warns about App Privacy as a manual step on the first submission', async function firstSubmission() {
    appleDocumentsByPath.set('/apps/app-1/appStoreVersions', {
      data: [
        {
          type: 'appStoreVersions',
          id: 'version-2',
          attributes: {
            versionString: '1.1.0',
            appStoreState: 'PREPARE_FOR_SUBMISSION',
            copyright: '2026 Demo Inc.',
          },
        },
      ],
    });

    const checks = await runAppleDoctor();
    const privacyCheck = pickCheck(checks, 'apple.privacy');
    const blockerCodes = listManualBlockers(iosSettings, checks).map(
      function pickBlockerCode(blocker) {
        return blocker.code;
      },
    );

    assert.equal(privacyCheck.status, 'warn');
    assert.equal(privacyCheck.manual, true);
    assert.equal(privacyCheck.url, 'https://appstoreconnect.apple.com/apps');
    assert.ok(blockerCodes.includes('APP_PRIVACY'));
  });

  it('drops the App Privacy and export compliance blockers once the checks pass', async function resolvedBlockers() {
    const checks = await runAppleDoctor();
    const blockerCodes = listManualBlockers(iosSettings, checks).map(
      function pickBlockerCode(blocker) {
        return blocker.code;
      },
    );

    assert.deepEqual(blockerCodes, ['AGREEMENTS_TAX_BANKING']);
  });

  it('warns when the planned version does not exist yet', async function missingVersion() {
    appleDocumentsByPath.set('/apps/app-1/appStoreVersions', {
      data: [
        {
          type: 'appStoreVersions',
          id: 'version-1',
          attributes: { versionString: '1.0.0', appStoreState: 'READY_FOR_SALE' },
        },
      ],
    });

    const checks = await runAppleDoctor();
    const codes = checks.map(function pickCheckCode(check) {
      return check.code;
    });

    assert.equal(pickCheck(checks, 'apple.version').status, 'warn');
    assert.equal(pickCheck(checks, 'apple.privacy').status, 'ok');
    assert.ok(!codes.includes('apple.copyright'));
    assert.ok(!codes.includes('apple.screenshots'));
  });

  it('warns about each gap in the planned version', async function versionGaps() {
    appleDocumentsByPath.set('/apps/app-1/appStoreVersions', {
      data: [
        {
          type: 'appStoreVersions',
          id: 'version-2',
          attributes: { versionString: '1.1.0', appStoreState: 'PREPARE_FOR_SUBMISSION' },
        },
      ],
    });
    appleDocumentsByPath.set('/appStoreVersions/version-2/appStoreReviewDetail', {
      data: {
        type: 'appStoreReviewDetails',
        id: 'review-1',
        attributes: { demoAccountRequired: true },
      },
    });
    appleDocumentsByPath.set('/appStoreVersions/version-2/appStoreVersionLocalizations', {
      data: [
        {
          type: 'appStoreVersionLocalizations',
          id: 'localization-en',
          attributes: { locale: 'en-US' },
        },
        {
          type: 'appStoreVersionLocalizations',
          id: 'localization-fr',
          attributes: { locale: 'fr-FR' },
        },
      ],
    });
    appleDocumentsByPath.set('/appStoreVersionLocalizations/localization-fr/placements', {
      data: [
        {
          type: 'appAssetLibraryPlacements',
          id: 'placement-2',
          attributes: { placementGroup: 'APP_IPAD_PRO_3GEN_129' },
        },
      ],
    });
    appleDocumentsByPath.set('/builds', {
      data: [
        {
          type: 'builds',
          id: 'build-4',
          attributes: { version: '4', usesNonExemptEncryption: null },
        },
      ],
    });
    appleDocumentsByPath.set('/apps/app-1/subscriptionGroups', {
      data: [{ type: 'subscriptionGroups', id: 'group-1', attributes: {} }],
      included: [
        {
          type: 'subscriptions',
          id: 'subscription-1',
          attributes: { productId: 'pro.monthly', state: 'MISSING_METADATA' },
        },
      ],
    });

    const checks = await runAppleDoctor();

    assert.equal(pickCheck(checks, 'apple.copyright').status, 'warn');
    // Matches the warning that asks for a demo account.
    assert.match(pickCheck(checks, 'apple.demoAccount').detail, /needs a demo account/);
    // Matches the fr-FR locale, which has no screenshots.
    assert.match(pickCheck(checks, 'apple.screenshots').detail, /fr-FR/);
    // Matches the en-US locale, which has screenshots.
    assert.doesNotMatch(pickCheck(checks, 'apple.screenshots').detail, /en-US/);
    assert.match(
      pickCheck(checks, 'apple.exportCompliance').detail,
      // Matches the warning about build 4's missing export compliance answer.
      /Build 4 has no export compliance answer/,
    );
    // Matches the pro.monthly product ID.
    assert.match(pickCheck(checks, 'apple.products').detail, /pro\.monthly/);
  });

  it('keeps readiness gaps as warnings so launch upload still runs', async function gapsDoNotBlockUpload() {
    appleDocumentsByPath.delete('/certificates');
    appleDocumentsByPath.delete('/apps/app-1/appInfos');
    appleDocumentsByPath.delete('/appStoreVersions/version-2/appStoreReviewDetail');

    const checks = await runAppleDoctor();
    const filteringFailedReadinessChecks = checks.filter(function isFailedReadinessCheck(check) {
      return READINESS_CODES.has(check.code) && check.status == 'fail';
    });

    assert.deepEqual(filteringFailedReadinessChecks, []);
    // Matches the warning that App Review details are missing.
    assert.match(pickCheck(checks, 'apple.demoAccount').detail, /no App Review details/);
    assert.equal(pickCheck(checks, 'apple.distributionCertificate').status, 'warn');
    assert.equal(pickCheck(checks, 'apple.ageRating').status, 'warn');
  });
});

describe('runDoctor Play readiness', function playReadiness() {
  let listedTracks: unknown[];
  let commitEdit: Mock<PlayEditClient['edits']['commit']>;
  let playClient: PlayEditClient;
  let runner: CommandRunner;

  beforeEach(function setUpPlayStore() {
    listedTracks = [
      { track: 'internal', releases: [{ versionCodes: ['3'], status: 'completed' }] },
    ];
    commitEdit = mock.fn<PlayEditClient['edits']['commit']>();
    playClient = {
      edits: {
        insert: mock.fn<PlayEditClient['edits']['insert']>(async function openEdit() {
          return { data: { id: 'edit-1' } };
        }),
        validate: mock.fn<PlayEditClient['edits']['validate']>(),
        bundles: {
          list: mock.fn<PlayEditClient['edits']['bundles']['list']>(),
          upload: mock.fn<PlayEditClient['edits']['bundles']['upload']>(),
        },
        deobfuscationfiles: {
          upload: mock.fn<PlayEditClient['edits']['deobfuscationfiles']['upload']>(),
        },
        tracks: {
          get: mock.fn<PlayEditClient['edits']['tracks']['get']>(),
          list: mock.fn<PlayEditClient['edits']['tracks']['list']>(async function listTracks() {
            return { data: { tracks: listedTracks } };
          }),
          update: mock.fn<PlayEditClient['edits']['tracks']['update']>(),
        },
        commit: commitEdit,
      },
    };
    runner = {
      run: mock.fn<CommandRunner['run']>(async function printToolVersion() {
        return { stdout: '', stderr: 'openjdk version "21"' };
      }),
    };
  });

  afterEach(function restoreMocks() {
    mock.reset();
  });

  async function runPlayDoctor(serviceAccountKey: string): Promise<DoctorCheck[]> {
    return runDoctor(androidSettings, {
      runner,
      async loadServiceAccountKey() {
        return serviceAccountKey;
      },
      createPlayEditClient() {
        return playClient;
      },
    });
  }

  it('passes once a track has a release', async function uploadedRelease() {
    const checks = await runPlayDoctor('{"client_email":"bot@demo.iam.gserviceaccount.com"}');
    const blockerCodes = listManualBlockers(androidSettings, checks).map(
      function pickBlockerCode(blocker) {
        return blocker.code;
      },
    );

    assert.equal(
      pickCheck(checks, 'google.serviceAccount').detail,
      'bot@demo.iam.gserviceaccount.com',
    );
    assert.equal(pickCheck(checks, 'google.firstUpload').status, 'ok');
    assert.deepEqual(blockerCodes, ['PLAY_PAYMENTS_PROFILE']);
    assert.equal(commitEdit.mock.callCount(), 0);
  });

  it('warns that the first upload is a manual step', async function noUpload() {
    listedTracks = [{ track: 'internal', releases: [] }];

    const checks = await runPlayDoctor('{"client_email":"bot@demo.iam.gserviceaccount.com"}');
    const firstUploadCheck = pickCheck(checks, 'google.firstUpload');

    assert.equal(firstUploadCheck.status, 'warn');
    assert.equal(firstUploadCheck.manual, true);
  });

  it('fails the service account and skips readiness for an unreadable key', async function brokenKey() {
    const checks = await runPlayDoctor('not a key');
    const codes = checks.map(function pickCheckCode(check) {
      return check.code;
    });

    assert.equal(pickCheck(checks, 'google.serviceAccount').status, 'fail');
    assert.ok(!codes.includes('google.firstUpload'));
  });
});
