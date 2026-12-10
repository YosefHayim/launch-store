import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { getKeychainSecret, SECURITY_TOOL_PATH } from '#src/keychain';
import { createMemoryKeychain } from '#src/keychain.fake';
import type { CommandRunner } from '#src/command-runner';
import { createAppStoreProfile, ensureSigning, type SigningClient } from '#src/apple/signing';

const profileDump =
  '<key>UUID</key><string>UUID-1</string><key>TeamIdentifier</key><array><string>TEAM1</string></array>';

test('ensureSigning creates a certificate and profile through ASC', async function createSigning(): Promise<void> {
  const commands: string[] = [];
  const sentStdin: string[] = [];
  const runner: CommandRunner = {
    async run(command, commandArguments, runSettings) {
      commands.push(`${command} ${commandArguments.join(' ')}`);
      sentStdin.push(runSettings?.stdin ?? '');

      if (command == 'xcodebuild') {
        assert.deepEqual(commandArguments, ['-version']);
        return { stdout: 'Xcode 26.0\nBuild version 17A324', stderr: '' };
      }

      // The first arg selects the openssl subcommand.
      const isCsrRequest = command == 'openssl' && commandArguments[0] == 'req';

      if (isCsrRequest) {
        // Output paths follow the -out and -keyout flag names.
        await writeFile(commandArguments[commandArguments.indexOf('-out') + 1] ?? '', 'csr');
        await writeFile(commandArguments[commandArguments.indexOf('-keyout') + 1] ?? '', 'key');
      }

      const isIdentityExport = command == 'openssl' && commandArguments[0] == 'pkcs12';

      if (isIdentityExport) {
        await writeFile(commandArguments[commandArguments.indexOf('-out') + 1] ?? '', 'p12');
      }

      const isProfileDecode = command == SECURITY_TOOL_PATH && commandArguments[0] == 'cms';

      if (isProfileDecode) {
        return {
          stdout: profileDump,
          stderr: '',
        };
      }

      return { stdout: '', stderr: '' };
    },
  };
  const memoryKeychain = createMemoryKeychain();
  const client: SigningClient = {
    async findOrCreateBundleId() {
      return 'bundle-1';
    },
    async createCertificate() {
      return { id: 'cert-1', content: Buffer.from('certificate').toString('base64') };
    },
    async createProfile() {
      return { id: 'profile-1', content: Buffer.from('profile').toString('base64') };
    },
  };
  const homeDirectory = await mkdtemp(join(tmpdir(), 'launch-home-'));
  const assets = await ensureSigning(
    client,
    { appName: 'Demo', bundleId: 'com.demo.app' },
    { runner, secrets: memoryKeychain.keychainRunner, homeDirectory },
  );

  assert.equal(assets.bundleIdId, 'bundle-1');
  assert.equal(assets.teamId, 'TEAM1');
  assert.ok(
    commands.some(function reqCommandFound(command) {
      return command.startsWith('openssl req');
    }),
  );

  // The pkcs12 export reads its passphrase from stdin, one line.
  const pkcs12Index = commands.findIndex(function isPkcs12Export(command) {
    return command.startsWith('openssl pkcs12');
  });
  const passphrase = (sentStdin[pkcs12Index] ?? '').trim();
  const hasPassphrase = passphrase.length > 0;

  assert.ok(hasPassphrase);
  assert.ok(
    commands.every(function isPassphraseHidden(command) {
      return !command.includes(passphrase);
    }),
  );
  assert.ok(
    sentStdin.some(function isIdentityImport(stdinLines) {
      return stdinLines.startsWith('import "') && stdinLines.includes(` -P ${passphrase} `);
    }),
  );
  assert.equal(
    await getKeychainSecret(memoryKeychain.keychainRunner, 'ios:com.demo.app:identity'),
    Buffer.from('p12').toString('base64'),
  );
  const installed = await stat(
    join(
      homeDirectory,
      'Library',
      'Developer',
      'Xcode',
      'UserData',
      'Provisioning Profiles',
      'UUID-1.mobileprovision',
    ),
  );
  assert.equal(installed.isFile(), true);
  assert.equal(
    await readFile(
      join(
        homeDirectory,
        'Library',
        'Developer',
        'Xcode',
        'UserData',
        'Provisioning Profiles',
        'UUID-1.mobileprovision',
      ),
      'utf8',
    ),
    'profile',
  );
});

test('Xcode 15 installs profiles in the legacy directory', async function installLegacyProfile(t): Promise<void> {
  const homeDirectory = await mkdtemp(join(tmpdir(), 'launch-home-'));
  t.after(() => rm(homeDirectory, { recursive: true, force: true }));
  const profileTarget = {
    appName: 'Demo',
    bundleId: 'com.demo.app',
    bundleIdId: 'bundle-1',
    certificateId: 'cert-1',
  };

  await createAppStoreProfile(
    {
      async createProfile() {
        return { id: 'profile-1', content: 'cHJvZmlsZQ==' };
      },
    },
    profileTarget,
    {
      homeDirectory,
      runner: {
        async run(command) {
          return { stdout: command == 'xcodebuild' ? 'Xcode 15.4' : profileDump, stderr: '' };
        },
      },
    },
  );
  const installed = join(
    homeDirectory,
    'Library',
    'MobileDevice',
    'Provisioning Profiles',
    'UUID-1.mobileprovision',
  );
  assert.equal(await readFile(installed, 'utf8'), 'profile');
});
