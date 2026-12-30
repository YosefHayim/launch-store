import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { appleWalletIdsSurface } from '#src/apple/wallet-ids';
import { createFakeStoreAccess } from '#src/store-sync/store-access.fake';
import {
  createFakeListingStore,
  createListingSettings,
  type FakeListingStore,
  uncapturedSurface,
} from '#src/store-sync/store-snapshots.fake';
import type { LaunchPlanDependencies } from '#src/store-sync/store-sync';
import { parseDocument, requireFields } from '#src/unknown-fields';
import { type AdoptCommandRequest, runAdoptCommand } from '#src/cli/adopt';
import type { CliUi } from '#src/cli/ui';
import { createQuietUi } from '#src/cli/ui.fake';

describe('runAdoptCommand', function describeAdoptCommand() {
  let projectPath: string;
  let settingsPath: string;
  let fakeListingStore: FakeListingStore;
  let adoptStores: LaunchPlanDependencies;
  let agentMessages: string[];

  beforeEach(async function createProject() {
    projectPath = await mkdtemp(join(tmpdir(), 'launch-adopt-command-'));
    settingsPath = join(projectPath, 'launch.config.ts');
    fakeListingStore = createFakeListingStore({ 'en-US': 'Live Name' });
    // Wallet IDs are not declared, so adopt must skip them instead of failing.
    adoptStores = {
      storeAccess: createFakeStoreAccess(),
      surfaces: [fakeListingStore.surface, appleWalletIdsSurface, uncapturedSurface],
    };
    agentMessages = [];
  });

  afterEach(async function deleteProject() {
    mock.reset();
    await rm(projectPath, { recursive: true, force: true });
  });

  function pickAgentReport(): Record<string, unknown> {
    return requireFields(parseDocument(agentMessages[0] ?? '', 'adopt json'), 'adopt json');
  }

  function collectAgentMessage(message: string): void {
    agentMessages.push(message);
  }

  it('writes the live store fields into launch.config.ts', async function adoptLiveListing() {
    await runAdoptCommand({
      ui: createQuietUi(false),
      out: collectAgentMessage,
      yes: true,
      isAgentReportRequested: true,
      settings: createListingSettings(projectPath, 'Planned Name'),
      settingsPath,
      dependencies: adoptStores,
    });

    const adoptReport = pickAgentReport();
    const settingsFile = await readFile(settingsPath, 'utf8');

    assert.deepEqual(adoptReport['changedFields'], ['ios.listing']);
    assert.equal(adoptReport['settingsPath'], settingsPath);
    assert.ok(settingsFile.includes('"Live Name"'));
    assert.ok(!settingsFile.includes('"Planned Name"'));
  });

  it('writes nothing when the confirmation is declined', async function declineAdoption() {
    await assert.rejects(
      async function adoptWithoutApproval() {
        await runAdoptCommand({
          ui: createQuietUi(false),
          yes: false,
          settings: createListingSettings(projectPath, 'Planned Name'),
          settingsPath,
          dependencies: adoptStores,
        });
      },
      { message: 'Cancelled.' },
    );

    await assert.rejects(stat(settingsPath), { code: 'ENOENT' });
  });

  it('warns that comments are lost, also with --yes, but never inside the JSON report', async function warnBeforeRewrite() {
    const printedWarnings: string[] = [];
    const warningUi: CliUi = {
      ...createQuietUi(false),
      warn(message) {
        printedWarnings.push(message);
      },
    };
    const adoptCommand: AdoptCommandRequest = {
      ui: warningUi,
      out: collectAgentMessage,
      yes: true,
      settings: createListingSettings(projectPath, 'Planned Name'),
      settingsPath,
      dependencies: adoptStores,
    };

    await runAdoptCommand({ ...adoptCommand, isAgentReportRequested: true });

    assert.deepEqual(printedWarnings, []);

    await runAdoptCommand(adoptCommand);

    assert.deepEqual(printedWarnings, [
      'Rewriting launch.config.ts drops its comments and formatting.',
    ]);
  });

  it('reports no fields when the file already matches', async function adoptMatchingSettings() {
    await runAdoptCommand({
      ui: createQuietUi(false),
      out: collectAgentMessage,
      yes: false,
      isAgentReportRequested: true,
      settings: createListingSettings(projectPath, 'Live Name'),
      settingsPath,
      dependencies: adoptStores,
    });

    assert.deepEqual(pickAgentReport()['changedFields'], []);
    await assert.rejects(stat(settingsPath), { code: 'ENOENT' });
  });
});
