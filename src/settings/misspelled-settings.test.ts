import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { createProjectFolder } from '#src/cli/settings-folder.fake';
import { loadLaunchSettings, parseLaunchSettings } from '#src/settings/launch-settings';

const IOS_APP = {
  name: 'Demo',
  bundleId: 'com.demo.app',
  version: '1.0.0',
  buildNumber: 1,
  scheme: 'Demo',
  projectPath: '.',
};

const ANDROID_APP = {
  name: 'Demo',
  packageName: 'com.demo.app',
  version: '1.0.0',
  versionCode: 1,
  track: 'production',
  projectPath: '.',
};

function parseWithIosSettings(iosSettings: Record<string, unknown>): void {
  parseLaunchSettings({ name: 'Demo', projectPath: '.', ios: { ...IOS_APP, ...iosSettings } });
}

describe('a misspelled setting stops the command and is named', function describeMisspellings() {
  it('at the top of launch.config.ts', function rejectTopLevelTypo() {
    assert.throws(
      function parseTypo() {
        parseLaunchSettings({
          name: 'Demo',
          projectPath: '.',
          appVersionSorce: 'local',
          ios: IOS_APP,
        });
      },
      {
        message:
          'launch.config.ts has unknown fields: appVersionSorce. Use name, projectPath, appVersionSource, ios, android.',
      },
    );
  });

  it('in android, so a staged rollout never becomes a full release', function rejectAndroidTypo() {
    assert.throws(
      function parseTypo() {
        parseLaunchSettings({
          name: 'Demo',
          projectPath: '.',
          android: { ...ANDROID_APP, rolloutFractoin: 0.1 },
        });
      },
      {
        message:
          'android has unknown fields: rolloutFractoin. Use name, packageName, version, versionCode, track, projectPath, releaseNotes, rolloutFraction, listing, images, dataSafety, testers, oneTimeProducts, subscriptions, countries.',
      },
    );
  });

  it('in ios, so a manual release never becomes an automatic one', function rejectIosTypo() {
    assert.throws(
      function parseTypo() {
        parseWithIosSettings({ relaseType: 'manual' });
      },
      {
        message:
          'ios has unknown fields: relaseType. Use name, bundleId, version, buildNumber, scheme, projectPath, releaseType, submissionDetails, listing, screenshots, testers, inAppPurchases, subscriptionGroups, price, countries, accessibility, walletIds, euDistribution, appEvents, customProductPages, appClip, gameCenter, experiments, testflight, vendorNumber.',
      },
    );
  });

  it('in the App Store listing of a language', function rejectListingTypo() {
    assert.throws(
      function parseTypo() {
        parseWithIosSettings({ listing: { 'en-US': { description: 'A calm game.' } } });
      },
      {
        message: 'ios.listing.en-US has unknown fields: description. Use appInfo, appStoreVersion.',
      },
    );
  });

  it('in the submission details', function rejectSubmissionDetailsTypo() {
    assert.throws(
      function parseTypo() {
        parseWithIosSettings({ submissionDetails: { reviewNote: 'No sign-in needed.' } });
      },
      {
        message:
          'ios.submissionDetails has unknown fields: reviewNote. Use ageRating, categories, reviewContact, demoAccount, reviewNotes.',
      },
    );
  });

  it('in the App Store categories', function rejectCategoriesTypo() {
    assert.throws(
      function parseTypo() {
        parseWithIosSettings({
          submissionDetails: { categories: { primary: 'GAMES', secundary: 'LIFESTYLE' } },
        });
      },
      {
        message:
          'ios.submissionDetails.categories has unknown fields: secundary. Use primary, primarySubcategories, secondary, secondarySubcategories.',
      },
    );
  });

  it('in the review contact', function rejectReviewContactTypo() {
    assert.throws(
      function parseTypo() {
        parseWithIosSettings({
          submissionDetails: {
            reviewContact: {
              firstName: 'Dana',
              lastName: 'Demo',
              phone: '+1 555 0100',
              email: 'dana@example.com',
              fax: '+1 555 0101',
            },
          },
        });
      },
      {
        message:
          'ios.submissionDetails.reviewContact has unknown fields: fax. Use firstName, lastName, phone, email.',
      },
    );
  });

  it('in the demo account', function rejectDemoAccountTypo() {
    assert.throws(
      function parseTypo() {
        parseWithIosSettings({
          submissionDetails: { demoAccount: { required: false, username: 'dana' } },
        });
      },
      {
        message:
          'ios.submissionDetails.demoAccount has unknown fields: username. Use required, name.',
      },
    );
  });
});

describe('an optional App Store answer with a wrong value', function describeWrongValues() {
  it('never clears the live second category', function rejectWrongSecondCategory() {
    for (const wrongCategory of ['', 6014, ['LIFESTYLE']]) {
      assert.throws(
        function parseWrongCategory() {
          parseWithIosSettings({
            submissionDetails: { categories: { primary: 'GAMES', secondary: wrongCategory } },
          });
        },
        {
          message:
            'ios.submissionDetails.categories.secondary must be a category id, such as LIFESTYLE.',
        },
      );
    }
  });

  it('never clears the live demo account name', function rejectWrongDemoAccountName() {
    assert.throws(
      function parseWrongName() {
        parseWithIosSettings({ submissionDetails: { demoAccount: { required: false, name: 42 } } });
      },
      { message: 'ios.submissionDetails.demoAccount.name must be text.' },
    );
  });

  it('is not needed: an app may have one category', function allowOneCategory() {
    const settings = parseLaunchSettings({
      name: 'Demo',
      projectPath: '.',
      ios: { ...IOS_APP, submissionDetails: { categories: { primary: 'GAMES' } } },
    });

    assert.deepEqual(settings.ios?.submissionDetails?.categories, { primary: 'GAMES' });
  });
});

it('the full example in docs/settings.md loads', async function loadDocumentedExample(testContext) {
  const projectFolder = await createProjectFolder(testContext);
  const settingsPath = join(projectFolder, 'launch.config.ts');
  const settingsGuide = await readFile(new URL('../../docs/settings.md', import.meta.url), 'utf8');
  const [, textFromExample = ''] = settingsGuide.split('```ts\n');
  const [exampleFileCode = ''] = textFromExample.split('```');

  await writeFile(settingsPath, exampleFileCode);

  const settings = await loadLaunchSettings(settingsPath);

  assert.equal(settings.ios?.releaseType, 'afterApproval');
  assert.equal(settings.android?.rolloutFraction, 0.1);
});
