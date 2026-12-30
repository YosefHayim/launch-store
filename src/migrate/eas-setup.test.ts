import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { loadEasSetup } from '#src/migrate/eas-setup';

describe('loadEasSetup', function describeEasSetup() {
  let projectFolder: string;

  beforeEach(async function createProjectFolder() {
    projectFolder = await mkdtemp(join(tmpdir(), 'launch-eas-setup-'));
  });

  afterEach(async function deleteProjectFolder() {
    await rm(projectFolder, { recursive: true, force: true });
  });

  async function saveProjectFile(fileName: string, fileFields: unknown): Promise<void> {
    await mkdir(projectFolder, { recursive: true });
    await writeFile(join(projectFolder, fileName), JSON.stringify(fileFields), 'utf8');
  }

  it('fills the iOS and Android apps from app.json and eas.json', async function mapExpoApp() {
    await saveProjectFile('app.json', {
      expo: {
        name: 'Demo App',
        version: '2.1.0',
        ios: { bundleIdentifier: 'com.acme.demo', buildNumber: '7' },
        android: { package: 'com.acme.demo', versionCode: 12 },
      },
    });
    await saveProjectFile('eas.json', {
      build: { production: { autoIncrement: true } },
      submit: { production: { android: { track: 'beta' } } },
    });

    const easSetup = await loadEasSetup(projectFolder);

    assert.equal(easSetup.settings.name, 'Demo App');
    assert.equal(easSetup.settings.ios?.bundleId, 'com.acme.demo');
    assert.equal(easSetup.settings.ios?.buildNumber, 7);
    assert.equal(easSetup.settings.ios?.scheme, 'demoapp');
    assert.equal(easSetup.settings.android?.versionCode, 12);
    assert.equal(easSetup.settings.android?.track, 'beta');
    assert.equal(easSetup.settings.android?.version, '2.1.0');
  });

  it('keeps a local EAS version source and raises numbers by hand', async function mapLocalVersionSource() {
    await saveProjectFile('app.json', {
      expo: { name: 'Demo', ios: { bundleIdentifier: 'com.acme.demo', buildNumber: '3' } },
    });
    await saveProjectFile('eas.json', {
      cli: { appVersionSource: 'local' },
      build: { production: { autoIncrement: true } },
    });

    const easSetup = await loadEasSetup(projectFolder);
    const noteLevels = easSetup.notes.map(function pickLevel(note) {
      return `${note.level}: ${note.message}`;
    });

    assert.equal(easSetup.settings.appVersionSource, 'local');
    assert.ok(
      noteLevels.includes(
        'manual: Build profile production uses autoIncrement. With appVersionSource local, Launch does not raise numbers; raise ios.buildNumber and android.versionCode before each upload.',
      ),
    );
  });

  it('leaves the version source unset for remote EAS numbers, so Launch reads the stores', async function mapRemoteVersionSource() {
    await saveProjectFile('app.json', {
      expo: { name: 'Demo', android: { package: 'com.acme.demo', versionCode: 4 } },
    });
    await saveProjectFile('eas.json', {
      cli: { appVersionSource: 'remote' },
      build: { production: { autoIncrement: true } },
    });

    const easSetup = await loadEasSetup(projectFolder);
    const noteLevels = easSetup.notes.map(function pickLevel(note) {
      return `${note.level}: ${note.message}`;
    });

    assert.equal(easSetup.settings.appVersionSource, undefined);
    assert.ok(
      noteLevels.includes(
        'mapped: Build profile production uses autoIncrement: launch upload takes the next build number and version code from App Store Connect and Play.',
      ),
    );
  });

  it('keeps key names, paths, and the key alias but never passwords or env values', async function keepSecretsOut() {
    await saveProjectFile('app.json', {
      expo: { name: 'Demo', android: { package: 'com.acme.demo' } },
    });
    await saveProjectFile('eas.json', {
      build: { production: { env: { API_TOKEN: 'token-should-stay-behind' } } },
    });
    await saveProjectFile('credentials.json', {
      android: {
        keystore: {
          keystorePath: 'android/upload.jks',
          keystorePassword: 'store-password-should-stay-behind',
          keyAlias: 'upload',
          keyPassword: 'key-password-should-stay-behind',
        },
      },
    });

    const easSetup = await loadEasSetup(projectFolder);
    const migratedWords = JSON.stringify(easSetup);

    assert.ok(migratedWords.includes('API_TOKEN'));
    assert.ok(migratedWords.includes('android/upload.jks (key alias upload)'));
    assert.ok(!migratedWords.includes('should-stay-behind'));
  });

  it('leaves the key alias out of the note when credentials.json has none', async function skipMissingKeyAlias() {
    await saveProjectFile('app.json', {
      expo: { name: 'Demo', android: { package: 'com.acme.demo' } },
    });
    await saveProjectFile('eas.json', {});
    await saveProjectFile('credentials.json', {
      android: { keystore: { keystorePath: 'android/upload.jks' } },
    });

    const easSetup = await loadEasSetup(projectFolder);
    const keystoreNote = easSetup.notes.find(function isKeystoreNote(note) {
      return note.message.includes('upload keystore');
    });

    assert.equal(
      keystoreNote?.message,
      'credentials.json points to the upload keystore android/upload.jks. Save it in the keychain with launch credentials keystore import android/upload.jks; its passwords were not copied.',
    );
  });

  it('asks for eas.json when the folder has none', async function rejectMissingEasFile() {
    await assert.rejects(
      function loadWithoutEasFile() {
        return loadEasSetup(projectFolder);
      },
      {
        message: `No eas.json in ${projectFolder}. Run launch migrate eas from the Expo project folder.`,
      },
    );
  });

  it('asks for a bundle ID or package name when app.json has neither', async function rejectAppWithoutIds() {
    await saveProjectFile('eas.json', {});

    await assert.rejects(
      function loadWithoutAppIds() {
        return loadEasSetup(projectFolder);
      },
      {
        message:
          'app.json has no expo.ios.bundleIdentifier or expo.android.package. Add one, or run launch init.',
      },
    );
  });
});
