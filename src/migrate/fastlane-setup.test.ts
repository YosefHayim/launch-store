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
