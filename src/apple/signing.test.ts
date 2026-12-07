import assert from 'node:assert/strict';
import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import type { KeychainRunner } from '#src/keychain';
import type { CommandRunner } from '#src/command-runner';
import { ensureSigning, type SigningClient } from '#src/apple/signing';

test('ensureSigning creates a certificate and profile through ASC', async function createSigning(): Promise<void> {
  const commands: string[] = [];
  const runner: CommandRunner = {
    async run(command, commandArguments) {
      commands.push(`${command} ${commandArguments.join(' ')}`);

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

      const isProfileDecode = command == 'security' && commandArguments[0] == 'cms';

      if (isProfileDecode) {
        return {
          stdout:
            '<key>UUID</key><string>UUID-1</string><key>TeamIdentifier</key><array><string>TEAM1</string></array>',
          stderr: '',
        };
      }

      return { stdout: '', stderr: '' };
    },
  };
  const savedSecrets = new Map<string, string>();
  const secrets: KeychainRunner = {
    async run(command, commandArguments) {
      assert.equal(command, 'security');

      const isFindSecretCommand = commandArguments[0] == 'find-generic-password';

      if (isFindSecretCommand) {
        throw Object.assign(new Error('missing'), { exitCode: 44 });
      }

      const accountIndex = commandArguments.indexOf('-a');
      const secretFlagIndex = commandArguments.indexOf('-w');
      const account = commandArguments[accountIndex + 1] ?? '';
      const savedSecret = commandArguments[secretFlagIndex + 1] ?? '';
      savedSecrets.set(account, savedSecret);

      return { stdout: '', stderr: '' };
    },
  };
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
    { runner, secrets, homeDirectory },
  );

  assert.equal(assets.bundleIdId, 'bundle-1');
  assert.equal(assets.teamId, 'TEAM1');
  assert.ok(
    commands.some(function reqCommandFound(command) {
      return command.startsWith('openssl req');
    }),
  );
  assert.ok(
    commands.some(function importCommandFound(command) {
      return command.startsWith('security import');
    }),
  );
  assert.ok(savedSecrets.has('ios:com.demo.app:identity'));
  const installed = await stat(
    join(
      homeDirectory,
      'Library',
      'MobileDevice',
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
        'MobileDevice',
        'Provisioning Profiles',
        'UUID-1.mobileprovision',
      ),
      'utf8',
    ),
    'profile',
  );
});
