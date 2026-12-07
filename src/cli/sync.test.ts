import assert from 'node:assert/strict';
import test from 'node:test';

import type { LaunchSettings } from '#src/settings/launch-settings';
import type { StoreAccess, StoreSurface } from '#src/store-sync/store-surface';
import { parseDocument, requireFields } from '#src/unknown-fields';
import { runSyncCommand } from '#src/cli/sync';
import type { CliUi } from '#src/cli/ui';

interface FakeSurface {
  surface: StoreSurface;
  appliedCount(): number;
}

const settings: LaunchSettings = { name: 'Demo', projectPath: '.' };

const storeAccess: StoreAccess = {
  async getAppleClient() {
    throw new Error('the fake surface must not reach App Store Connect.');
  },
  async loadDemoAccountPassword() {
    return null;
  },
  async getPlayStoreListingClient() {
    throw new Error('Play is not used in this test.');
  },
};

function createFakeSurface(): FakeSurface {
  let applied = 0;
  const surface: StoreSurface = {
    name: 'fakeSurface',
    store: 'apple',
    async planChanges() {
      return {
        surface: 'fakeSurface',
        store: 'apple',
        changes: [{ field: 'notes', live: 'Old notes.', planned: 'New notes.' }],
        manualBlockers: [],
        async applyChanges() {
          applied += 1;
        },
      };
    },
  };

  return {
    surface,
    appliedCount() {
      return applied;
    },
  };
}

function createQuietUi(confirmAnswer: boolean): CliUi {
  return {
    intro() {},
    outro() {},
    step() {},
    warn() {},
    error() {},
    note() {},
    async askQuestion() {
      throw new Error('sync must not ask questions.');
    },
    async password() {
      throw new Error('sync must not ask for a password.');
    },
    async select() {
      throw new Error('sync must not ask the user to pick.');
    },
    async confirm() {
      return confirmAnswer;
    },
  };
}

test('plan --json reports the changes without applying them', async function reportPlanOnly(): Promise<void> {
  const fakeSurface = createFakeSurface();
  const messages: string[] = [];

  await runSyncCommand({
    ui: createQuietUi(true),
    out(message) {
      messages.push(message);
    },
    command: 'plan',
    yes: false,
    isAgentReportRequested: true,
    settings,
    dependencies: { storeAccess, surfaces: [fakeSurface.surface] },
  });

  const planReport = requireFields(parseDocument(messages[0] ?? '', 'plan json'), 'plan json');

  assert.equal(planReport['schemaVersion'], 1);
  assert.equal(planReport['command'], 'plan');
  assert.deepEqual(planReport['surfacePlans'], [
    {
      surface: 'fakeSurface',
      store: 'apple',
      changes: [{ field: 'notes', live: 'Old notes.', planned: 'New notes.' }],
      manualBlockers: [],
    },
  ]);
  assert.equal(fakeSurface.appliedCount(), 0);
});

test('sync stops with Cancelled. when the change is declined', async function declineSync(): Promise<void> {
  const fakeSurface = createFakeSurface();

  await assert.rejects(
    function runDeclinedSync() {
      return runSyncCommand({
        ui: createQuietUi(false),
        command: 'sync',
        yes: false,
        settings,
        dependencies: { storeAccess, surfaces: [fakeSurface.surface] },
      });
    },
    { message: 'Cancelled.' },
  );
  assert.equal(fakeSurface.appliedCount(), 0);
});

test('sync --yes applies the changes and reports them', async function applySync(): Promise<void> {
  const fakeSurface = createFakeSurface();
  const messages: string[] = [];

  await runSyncCommand({
    ui: createQuietUi(false),
    out(message) {
      messages.push(message);
    },
    command: 'sync',
    yes: true,
    isAgentReportRequested: true,
    settings,
    dependencies: { storeAccess, surfaces: [fakeSurface.surface] },
  });

  const syncReport = requireFields(parseDocument(messages[0] ?? '', 'sync json'), 'sync json');

  assert.equal(syncReport['command'], 'sync');
  assert.ok(Array.isArray(syncReport['applied']));
  assert.equal(syncReport['applied'].length, 1);
  assert.equal(fakeSurface.appliedCount(), 1);
});
