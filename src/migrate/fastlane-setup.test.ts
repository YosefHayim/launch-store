import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { loadFastlaneSetup } from '#src/migrate/fastlane-setup';

const APPFILE = `app_identifier("com.acme.demo")
apple_id("dev@acme.test")
package_name("com.acme.demo")
json_key_file("play-key.json")
`;

const FASTFILE = `default_platform(:ios)

platform :ios do
  lane :beta do
    increment_build_number
    build_app(scheme: "Demo")
    upload_to_testflight
  end
end

platform :android do
  lane :deploy do
    gradle(task: "bundle")
    upload_to_play_store
  end
end
`;

describe('loadFastlaneSetup', function describeFastlaneSetup() {
  let projectFolder: string;

  beforeEach(async function createProjectFolder() {
    projectFolder = await mkdtemp(join(tmpdir(), 'launch-fastlane-setup-'));
  });

  afterEach(async function deleteProjectFolder() {
    await rm(projectFolder, { recursive: true, force: true });
  });

  async function saveFastlaneFile(filePath: string, fileWords: string): Promise<void> {
    const fullPath = join(projectFolder, 'fastlane', filePath);

    await mkdir(dirname(fullPath), { recursive: true });
    await writeFile(fullPath, fileWords, 'utf8');
  }

  it('fills both apps and maps each lane to a Launch command', async function mapLanes() {
    await saveFastlaneFile('Appfile', APPFILE);
    await saveFastlaneFile('Fastfile', FASTFILE);

    const fastlaneSetup = await loadFastlaneSetup(projectFolder);
    const noteMessages = fastlaneSetup.notes.map(function pickMessage(note) {
      return note.message;
    });

    assert.equal(fastlaneSetup.settings.ios?.bundleId, 'com.acme.demo');
    assert.equal(fastlaneSetup.settings.ios?.scheme, 'Demo');
    assert.equal(fastlaneSetup.settings.android?.packageName, 'com.acme.demo');
    assert.equal(fastlaneSetup.settings.android?.track, 'production');
    assert.ok(
      noteMessages.some(function isBetaLaneNote(message) {
        return message.startsWith('Lane ios beta runs build_app');
      }),
    );
    assert.ok(
      noteMessages.some(function isDeployLaneNote(message) {
        return message.startsWith('Lane android deploy runs gradle');
      }),
    );
    assert.ok(
      noteMessages.includes(
        'Lane ios beta runs increment_build_number: launch upload takes the next build number and version code from App Store Connect and Play.',
      ),
    );
  });

  it('copies the store listings and leaves review_information behind', async function copyListings() {
    await saveFastlaneFile('Appfile', APPFILE);
    await saveFastlaneFile('metadata/en-US/name.txt', 'Demo App\n');
    await saveFastlaneFile('metadata/en-US/release_notes.txt', 'Bug fixes.\n');
    await saveFastlaneFile(
      'metadata/review_information/demo_password.txt',
      'review-password-should-stay-behind',
    );
    await saveFastlaneFile('metadata/android/en-US/title.txt', 'Demo Play');

    const fastlaneSetup = await loadFastlaneSetup(projectFolder);
    const skippedNote = fastlaneSetup.notes.find(function isSkippedNote(note) {
      return note.level == 'skipped';
    });

    assert.deepEqual(fastlaneSetup.settings.ios?.listing, {
      'en-US': { appInfo: { name: 'Demo App' }, appStoreVersion: { whatsNew: 'Bug fixes.' } },
    });
    assert.deepEqual(fastlaneSetup.settings.android?.listing, { 'en-US': { title: 'Demo Play' } });
    assert.ok(skippedNote?.message.includes('review_information'));
    assert.ok(!JSON.stringify(fastlaneSetup).includes('should-stay-behind'));
  });

  it('copies listings only from folders named after a store locale', async function skipOtherFolders() {
    await saveFastlaneFile('Appfile', APPFILE);

    for (const folderName of ['en-US', 'zh-Hans', 'default', 'en-US_old']) {
      // biome-ignore lint/performance/noAwaitInLoops: four small files, written in order.
      await saveFastlaneFile(`metadata/${folderName}/name.txt`, 'Demo App\n');
    }

    const fastlaneSetup = await loadFastlaneSetup(projectFolder);

    assert.deepEqual(Object.keys(fastlaneSetup.settings.ios?.listing ?? {}).sort(), [
      'en-US',
      'zh-Hans',
    ]);
  });

  it('never copies the match git_url or .env values', async function keepSecretsOut() {
    await saveFastlaneFile('Appfile', APPFILE);
    await saveFastlaneFile(
      'Matchfile',
      'git_url("https://user:token-should-stay-behind@example.test/certs.git")\ntype("appstore")\n',
    );
    await saveFastlaneFile(
      '.env',
      'export MATCH_PASSWORD=password-should-stay-behind\nAPP_TOKEN=token-should-stay-behind\n',
    );
    await saveFastlaneFile('.env.example', 'EXAMPLE_ONLY=1\n');

    const fastlaneSetup = await loadFastlaneSetup(projectFolder);
    const migratedWords = JSON.stringify(fastlaneSetup);

    assert.ok(migratedWords.includes('MATCH_PASSWORD, APP_TOKEN'));
    assert.ok(!migratedWords.includes('EXAMPLE_ONLY'));
    assert.ok(!migratedWords.includes('should-stay-behind'));
  });

  it('reads a setting in every way Ruby can write it, and skips comments', async function readRubyStyles() {
    await saveFastlaneFile(
      'Appfile',
      [
        '# app_identifier("com.old.app")',
        'app_identifier_suffix "beta"',
        'app_identifier(',
        "  'com.acme.demo'",
        ')',
        "\tpackage_name 'com.acme.play' # the Play app",
      ].join('\n'),
    );
    await saveFastlaneFile('Supplyfile', "track 'beta'\njson_key ''\n");
    await saveFastlaneFile('Fastfile', 'build_app(myscheme: "Wrong", scheme : \'Demo Release\')\n');

    const { settings } = await loadFastlaneSetup(projectFolder);

    assert.equal(settings.ios?.bundleId, 'com.acme.demo');
    assert.equal(settings.ios?.scheme, 'Demo Release');
    assert.equal(settings.android?.packageName, 'com.acme.play');
    assert.equal(settings.android?.track, 'beta');
  });

  it('reads private lanes, lanes with options, and actions only as whole words', async function readLaneStyles() {
    await saveFastlaneFile('Appfile', APPFILE);
    await saveFastlaneFile(
      'Fastfile',
      [
        'lane :first do |options|',
        '  gym(clean: true)',
        'end',
        'platform  :ios do',
        '\tprivate_lane :sign_2 do',
        '    match(type: "development")',
        '  end',
        '  # lane :old do',
        '  lane :tidy do',
        '    gymnastics',
        '    my_match',
        '  end',
        'end',
      ].join('\n'),
    );

    const fastlaneSetup = await loadFastlaneSetup(projectFolder);
    const laneMessages = fastlaneSetup.notes
      .map(function pickMessage(note) {
        return note.message;
      })
      .filter(function isLaneMessage(message) {
        return message.startsWith('Lane');
      });

    assert.deepEqual(laneMessages, [
      'Lane first runs gym: launch upload builds and uploads the iOS app.',
      'Lane ios sign_2 runs match: make signing files with launch credentials certificates create and launch credentials profiles create.',
      'Lanes ios tidy run steps Launch does not know. Keep them in fastlane or move them to a script.',
    ]);
  });

  async function readEnvironmentNote(environmentLines: string[]): Promise<string | undefined> {
    await saveFastlaneFile('Appfile', APPFILE);
    await saveFastlaneFile('.env', environmentLines.join('\n'));

    const fastlaneSetup = await loadFastlaneSetup(projectFolder);
    const environmentNote = fastlaneSetup.notes.find(function isEnvironmentNote(note) {
      return note.message.startsWith('fastlane/.env');
    });

    return environmentNote?.message;
  }

  it('names the .env keys, also with export and spaces, and skips comments', async function readKeyNames() {
    const environmentNote = await readEnvironmentNote([
      '# OLD_KEY=1',
      '  export  FIRST_KEY = one=two',
      '',
      'export=1 # the "last" one',
    ]);

    assert.equal(
      environmentNote,
      'fastlane/.env sets FIRST_KEY, export. Values were not copied; set them in your shell or CI.',
    );
  });

  it('never names a line inside a quoted secret, and names the key after it', async function skipQuotedSecret() {
    const environmentNote = await readEnvironmentNote([
      'SIGNING_KEY="-----BEGIN KEY-----',
      'INSIDE_DOUBLE=made-up',
      'escaped \\" quote',
      'STILL_INSIDE=made-up',
      'bWFkZXVw=',
      '-----END KEY-----" # the signing key',
      "PLAY_KEY='first line",
      'INSIDE_SINGLE=made-up',
      "'",
      'LAST_KEY=1',
    ]);

    assert.equal(
      environmentNote,
      'fastlane/.env sets SIGNING_KEY, PLAY_KEY, LAST_KEY. Values were not copied; set them in your shell or CI.',
    );
  });

  it('never names the last line of a secret without quotes', async function skipBareSecretEnd() {
    const environmentNote = await readEnvironmentNote([
      'SIGNING_KEY=bWFkZXVwbWFkZXVw',
      'bWFkZXVw=',
      'QQ==',
      'LAST_KEY=1',
    ]);

    assert.equal(
      environmentNote,
      'fastlane/.env sets SIGNING_KEY, LAST_KEY. Some names may be missing, because the end of a value was not clear. Values were not copied; set them in your shell or CI.',
    );
  });

  it('never names the last line of a secret that has a comment after it', async function skipCommentedSecretEnd() {
    const environmentNote = await readEnvironmentNote([
      'SIGNING_KEY=bWFkZXVwbWFkZXVw',
      'bWFkZXVw== # note',
      'bWFkZXVw= # note',
      'LAST_KEY=1',
    ]);

    assert.equal(
      environmentNote,
      'fastlane/.env sets SIGNING_KEY, LAST_KEY. Some names may be missing, because the end of a value was not clear. Values were not copied; set them in your shell or CI.',
    );
  });

  it('says that names may be missing when it skips a name without a value', async function reportSkippedName() {
    const environmentNote = await readEnvironmentNote(['FIRST_KEY=1', 'EMPTY_KEY=', 'LAST_KEY=2']);

    assert.equal(
      environmentNote,
      'fastlane/.env sets FIRST_KEY, LAST_KEY. Some names may be missing, because the end of a value was not clear. Values were not copied; set them in your shell or CI.',
    );
  });

  const unclearSecrets = [
    { form: 'a secret without quotes over three lines', secretLines: ['bWFk', 'bWFk'] },
    { form: 'a quote that never closes', secretLines: ['"first line'] },
    { form: 'a quote in the middle', secretLines: ['first"line'] },
    { form: 'text after the closing quote', secretLines: ['"first"second"'] },
    { form: 'an escaped single quote', secretLines: ["'first\\'"] },
    { form: 'two backslashes before a double quote', secretLines: ['"first\\\\"'] },
    { form: 'a line that goes on after a backslash', secretLines: ['first\\'] },
  ];

  for (const { form, secretLines } of unclearSecrets) {
    it(`leaves out every later line when the end of a secret is unclear: ${form}`, async function stopAtUnclearSecret() {
      const environmentNote = await readEnvironmentNote([
        'FIRST_KEY=1',
        `SIGNING_KEY=${secretLines.join('\n')}`,
        'MAYBE_INSIDE=made-up',
      ]);

      assert.equal(
        environmentNote,
        'fastlane/.env sets FIRST_KEY, SIGNING_KEY. Some names may be missing, because the end of a value was not clear. Values were not copied; set them in your shell or CI.',
      );
    });
  }

  it('says so when it can name no key of an environment file', async function readNoKeyNames() {
    const environmentNote = await readEnvironmentNote(['not a key', 'MAYBE_INSIDE=made-up']);

    assert.equal(
      environmentNote,
      'fastlane/.env has no name that launch can read safely. Values were not copied; set them in your shell or CI.',
    );
  });

  it('keeps the first setting and key name of a file saved with a byte order mark', async function skipByteOrderMark() {
    await saveFastlaneFile('Appfile', `\uFEFF${APPFILE}`);
    await saveFastlaneFile('.env', '\uFEFFFIRST_KEY=1\nSECOND_KEY=2\n');

    const { settings, notes } = await loadFastlaneSetup(projectFolder);

    assert.equal(settings.ios?.bundleId, 'com.acme.demo');
    assert.ok(
      notes.some(function namesBothKeys(note) {
        return note.message.startsWith('fastlane/.env sets FIRST_KEY, SECOND_KEY.');
      }),
    );
  });

  it('asks for a fastlane file when the folder has none', async function rejectMissingFastlane() {
    await assert.rejects(
      function loadWithoutFastlane() {
        return loadFastlaneSetup(projectFolder);
      },
      {
        message: `No Appfile, Fastfile, Matchfile, Supplyfile, or Deliverfile in ${projectFolder} or its fastlane folder. Run launch migrate fastlane from the app folder.`,
      },
    );
  });
});
