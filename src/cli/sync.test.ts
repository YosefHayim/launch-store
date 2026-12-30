import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it, mock, type Mock } from 'node:test';

import type { LaunchSettings } from '#src/settings/launch-settings';
import { createFakeStoreAccess } from '#src/store-sync/store-access.fake';
import { listStoreSnapshots } from '#src/store-sync/store-snapshots';
import {
  createFakeListingStore,
  createListingSettings,
} from '#src/store-sync/store-snapshots.fake';
import type { StoreSurface, SurfacePlan } from '#src/store-sync/store-surface';
import { parseDocument, pickErrorMessage, requireFields } from '#src/unknown-fields';
import { runSyncCommand } from '#src/cli/sync';
import { createQuietUi, createRecordingUi } from '#src/cli/ui.fake';

const storeAccess = createFakeStoreAccess();

describe('runSyncCommand', function describeSyncCommand() {
  let settings: LaunchSettings;
  let applyNotes: Mock<SurfacePlan['applyChanges']>;
  let notesSurface: StoreSurface;
  let agentMessages: string[];

  beforeEach(async function createProject() {
    settings = { name: 'Demo', projectPath: await mkdtemp(join(tmpdir(), 'launch-sync-')) };
    applyNotes = mock.fn(async function applyNewNotes() {});
    notesSurface = {
      name: 'notes',
      store: 'apple',
      async planChanges() {
        return {
          surface: 'notes',
          store: 'apple',
          changes: [{ field: 'notes', live: 'Old notes.', planned: 'New notes.' }],
          manualBlockers: [],
          applyChanges: applyNotes,
        };
      },
    };
    agentMessages = [];
  });

  afterEach(async function deleteProject() {
    mock.reset();
    await rm(settings.projectPath, { recursive: true, force: true });
  });

  function pickAgentReport(): Record<string, unknown> {
    return requireFields(parseDocument(agentMessages[0] ?? '', 'sync json'), 'sync json');
  }

  function collectAgentMessage(message: string): void {
    agentMessages.push(message);
  }

  it('plan --json reports the changes without applying them', async function reportPlanOnly() {
    await runSyncCommand({
      ui: createQuietUi(true),
      out: collectAgentMessage,
      command: 'plan',
      yes: false,
      isAgentReportRequested: true,
      settings,
      dependencies: { storeAccess, surfaces: [notesSurface] },
    });

    const planReport = pickAgentReport();

    assert.equal(planReport['schemaVersion'], 1);
    assert.equal(planReport['command'], 'plan');
    assert.deepEqual(planReport['surfacePlans'], [
      {
        surface: 'notes',
        store: 'apple',
        changes: [{ field: 'notes', live: 'Old notes.', planned: 'New notes.' }],
        manualBlockers: [],
      },
    ]);
    assert.equal(applyNotes.mock.callCount(), 0);
  });

  it('sync stops with Cancelled. when the change is declined', async function declineSync() {
    await assert.rejects(
      function runDeclinedSync() {
        return runSyncCommand({
          ui: createQuietUi(false),
          command: 'sync',
          yes: false,
          settings,
          dependencies: { storeAccess, surfaces: [notesSurface] },
        });
      },
      { message: 'Cancelled.' },
    );
    assert.equal(applyNotes.mock.callCount(), 0);
  });

  it('sync --yes saves a snapshot, applies the changes, and reports both', async function applySync() {
    await runSyncCommand({
      ui: createQuietUi(false),
      out: collectAgentMessage,
      command: 'sync',
      yes: true,
      isAgentReportRequested: true,
      settings,
      dependencies: { storeAccess, surfaces: [notesSurface] },
    });

    const syncReport = pickAgentReport();
    const snapshot = requireFields(syncReport['snapshot'], 'snapshot');

    assert.equal(syncReport['command'], 'sync');
    assert.ok(Array.isArray(syncReport['applied']));
    assert.equal(syncReport['applied'].length, 1);
    assert.deepEqual(snapshot['uncapturedSurfaces'], [{ store: 'apple', surface: 'notes' }]);
    assert.equal(applyNotes.mock.callCount(), 1);
  });

  it('sync promises undo only for the areas it saved, and names the other ones', async function describeUndo() {
    const shownLines: string[] = [];
    const listingStore = createFakeListingStore({ 'en-US': 'Old Name' });

    await runSyncCommand({
      ui: createRecordingUi(true, shownLines),
      command: 'sync',
      yes: true,
      settings: createListingSettings(settings.projectPath, 'New Name'),
      dependencies: { storeAccess, surfaces: [listingStore.surface, notesSurface] },
    });

    const [snapshot] = await listStoreSnapshots(settings.projectPath);

    assert.equal(
      shownLines.at(-1),
      `outro: Store updated.\nUndo apple storeListing with launch snapshot restore ${snapshot?.id}.\nCan't be undone by launch: apple notes.`,
    );
  });

  it('a sync that stops halfway names the finished area and the saved snapshot', async function stopHalfway() {
    const listingStore = createFakeListingStore({ 'en-US': 'Old Name' });

    applyNotes.mock.mockImplementation(async function failToApply() {
      throw new Error('Apple is down.');
    });

    let stoppedMessage = '';

    try {
      await runSyncCommand({
        ui: createQuietUi(true),
        out: collectAgentMessage,
        command: 'sync',
        yes: true,
        isAgentReportRequested: true,
        settings: createListingSettings(settings.projectPath, 'New Name'),
        dependencies: { storeAccess, surfaces: [listingStore.surface, notesSurface] },
      });
    } catch (error) {
      stoppedMessage = pickErrorMessage(error);
    }

    const [snapshot] = await listStoreSnapshots(settings.projectPath);

    assert.equal(
      stoppedMessage,
      [
        'Stopped at apple notes: Apple is down.',
        'Updated before that: apple storeListing.',
        'apple notes may be partly updated.',
        `The state before this run is snapshot ${snapshot?.id}.`,
        `Undo apple storeListing with launch snapshot restore ${snapshot?.id}.`,
        "Can't be undone by launch: apple notes.",
      ].join('\n'),
    );

    const syncReport = pickAgentReport();

    assert.equal(agentMessages.length, 1);
    assert.deepEqual(syncReport['failed'], {
      store: 'apple',
      surface: 'notes',
      message: 'Apple is down.',
    });
    assert.deepEqual(syncReport['snapshot'], snapshot);
    assert.ok(Array.isArray(syncReport['applied']));
    assert.equal(syncReport['applied'].length, 1);
  });

  it('a sync with only a locked item says that a manual step is left', async function remindOfLockedItem() {
    const shownLines: string[] = [];
    const lockedSurface: StoreSurface = {
      name: 'in-app events',
      store: 'apple',
      async planChanges() {
        return {
          surface: 'in-app events',
          store: 'apple',
          changes: [],
          manualBlockers: [
            {
              code: 'APPLE_EVENT_LOCKED',
              store: 'apple',
              label: 'The event is locked',
              detail: 'It is in review.',
              url: 'https://appstoreconnect.apple.com/apps',
              source: 'https://developer.apple.com',
              leavesOut: 'item',
            },
          ],
          applyChanges: applyNotes,
        };
      },
    };

    await runSyncCommand({
      ui: createRecordingUi(true, shownLines),
      command: 'sync',
      yes: true,
      settings,
      dependencies: { storeAccess, surfaces: [lockedSurface] },
    });

    assert.deepEqual(shownLines.slice(-2), [
      'warn: Not done by launch: 1 manual step(s), listed above.',
      'outro: No store changes to send.',
    ]);
    assert.equal(applyNotes.mock.callCount(), 0);
  });

  it('a sync that leaves out a locked area names it, and never writes it', async function nameLockedArea() {
    const shownLines: string[] = [];
    const listingStore = createFakeListingStore({ 'en-US': 'Old Name' });
    const lockedSurface: StoreSurface = {
      name: 'App Clip',
      store: 'apple',
      async planChanges() {
        return {
          surface: 'App Clip',
          store: 'apple',
          changes: [{ field: 'action', live: 'VIEW', planned: 'OPEN' }],
          manualBlockers: [
            {
              code: 'APPLE_VERSION_LOCKED',
              store: 'apple',
              label: 'The version is locked',
              detail: 'It is in review.',
              url: 'https://appstoreconnect.apple.com/apps',
              source: 'https://developer.apple.com',
              leavesOut: 'area',
            },
          ],
          applyChanges: applyNotes,
        };
      },
    };

    await runSyncCommand({
      ui: createRecordingUi(true, shownLines),
      command: 'sync',
      yes: true,
      settings: createListingSettings(settings.projectPath, 'New Name'),
      dependencies: { storeAccess, surfaces: [listingStore.surface, lockedSurface] },
    });

    assert.ok(shownLines.includes('warn: Not sent, because it is locked: apple App Clip.'));
    assert.equal(listingStore.liveNames['en-US'], 'New Name');
    assert.equal(applyNotes.mock.callCount(), 0);
  });
});
