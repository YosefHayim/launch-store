import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { getKeychainSecret, saveKeychainSecret, SECURITY_TOOL_PATH } from '#src/keychain';
import { createMemoryKeychain } from '#src/keychain.fake';
import type { CommandRunner } from '#src/command-runner';
import type { AppleRequestClient } from '#src/apple/connection/client';
import type { AppleDocument } from '#src/apple/connection/documents';
import { ensureSigning, hasStoredIdentity } from '#src/apple/signing/signing-assets';
import { parseDocument } from '#src/unknown-fields';

test('a certificate saved by launch 2.0.0, without its password, is still used', async function useOldIdentity(): Promise<void> {
  const { keychainRunner } = createMemoryKeychain();
  const certificateFile = Buffer.from('p12').toString('base64');

  await saveKeychainSecret(keychainRunner, 'ios:com.demo.app:identity', certificateFile);

  assert.ok(await hasStoredIdentity('ios:com.demo.app:identity', keychainRunner));
});

test('a missing certificate and profile are created through App Store Connect', async function createSigning(): Promise<void> {
  const commands: string[] = [];
  const sentStdin: string[] = [];
  const runner: CommandRunner = {
    async run(command, commandArguments, runSettings) {
      commands.push(`${command} ${commandArguments.join(' ')}`);
      sentStdin.push(runSettings?.stdin ?? '');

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
          stdout:
            '<key>UUID</key><string>UUID-1</string><key>TeamIdentifier</key><array><string>TEAM1</string></array>',
          stderr: '',
        };
      }

      return { stdout: '', stderr: '' };
    },
  };
  const memoryKeychain = createMemoryKeychain();
  const client: AppleRequestClient = {
    async request(method: string, path: string): Promise<AppleDocument> {
      switch (`${method} ${path}`) {
        case 'GET /bundleIds?filter[identifier]=com.demo.app&limit=1':
          return { data: [{ id: 'bundle-1', attributes: {} }] };
        case 'POST /certificates': {
          const certificateContent = Buffer.from('certificate').toString('base64');

          return { data: { id: 'cert-1', attributes: { certificateContent } } };
        }
        case 'POST /profiles': {
          const profileContent = Buffer.from('profile').toString('base64');

          return { data: { id: 'profile-1', attributes: { profileContent } } };
        }
        default:
          throw new Error(`Unexpected ${method} ${path}`);
      }
    },
  };
  const homeDirectory = await mkdtemp(join(tmpdir(), 'launch-home-'));
  const assets = await ensureSigning({
    client,
    signingTarget: { appName: 'Demo', bundleId: 'com.demo.app' },
    dependencies: { runner, secrets: memoryKeychain.keychainRunner, homeDirectory },
  });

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

  // The saved certificate file is only useful together with the password that opens it.
  const savedIdentity = await getKeychainSecret(
    memoryKeychain.keychainRunner,
    'ios:com.demo.app:identity',
  );

  assert.deepEqual(parseDocument(savedIdentity ?? '', 'saved identity'), {
    certificateFile: Buffer.from('p12').toString('base64'),
    password: passphrase,
  });
  assert.ok(!memoryKeychain.sentArgumentLists.flat().join(' ').includes(passphrase));
  assert.ok(!JSON.stringify(assets).includes(passphrase));
  assert.ok(await hasStoredIdentity(assets.identityAccount, memoryKeychain.keychainRunner));
  // Xcode 16 and newer read UserData; older Xcode reads MobileDevice.
  const xcodeProfileDirectories = [
    join(homeDirectory, 'Library', 'Developer', 'Xcode', 'UserData', 'Provisioning Profiles'),
    join(homeDirectory, 'Library', 'MobileDevice', 'Provisioning Profiles'),
  ];

  for (const profilesDirectory of xcodeProfileDirectories) {
    // biome-ignore lint/performance/noAwaitInLoops: each folder is checked on its own for a clear failure.
    const installedProfile = await readFile(
      join(profilesDirectory, 'UUID-1.mobileprovision'),
      'utf8',
    );

    assert.equal(installedProfile, 'profile');
  }
});
