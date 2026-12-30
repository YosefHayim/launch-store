import assert from 'node:assert/strict';
import test from 'node:test';

import { runRolloutCommand, type RolloutCommandRequest } from '#src/cli/rollout';
import { createQuietUi, createRecordingUi } from '#src/cli/ui.fake';
import type { PlayEditClient, PlayRelease } from '#src/google-play/client';

/** An Android app with two running rollouts, and the releases that Play received. */
function createRunningRollouts() {
  const sentReleases: PlayRelease[] = [];
  const playClient: PlayEditClient = {
    edits: {
      async insert() {
        return { data: { id: 'edit-1' } };
      },
      async validate() {},
      bundles: {
        async list() {
          return { data: {} };
        },
        async upload() {
          return { data: {} };
        },
      },
      deobfuscationfiles: {
        async upload() {
          return { data: {} };
        },
      },
      tracks: {
        async list() {
          return { data: { tracks: [] } };
        },
        async get() {
          return {
            data: {
              track: 'production',
              releases: [
                { versionCodes: ['11'], status: 'inProgress', userFraction: 0.5 },
                { versionCodes: ['12'], status: 'inProgress', userFraction: 0.05 },
              ],
            },
          };
        },
        async update(trackUpdate) {
          sentReleases.push(...trackUpdate.requestBody.releases);
        },
      },
      async commit() {},
    },
  };
  const holdCommand: RolloutCommandRequest = {
    ui: createQuietUi(true),
    action: 'hold',
    platform: 'android',
    versionCode: '12',
    yes: true,
    settings: {
      name: 'Demo',
      projectPath: '.',
      android: {
        name: 'Demo',
        packageName: 'com.demo.app',
        version: '1.2.0',
        versionCode: 12,
        track: 'production',
        projectPath: '.',
      },
    },
    dependencies: {
      async loadServiceAccountKey() {
        return '{}';
      },
      createPlayEditClient() {
        return playClient;
      },
    },
  };

  return { sentReleases, holdCommand };
}

test('--version-code picks the Play release that is changed', async function holdChosenRelease() {
  const { sentReleases, holdCommand } = createRunningRollouts();

  await runRolloutCommand(holdCommand);

  assert.deepEqual(sentReleases, [
    { versionCodes: ['11'], status: 'inProgress', userFraction: 0.5 },
    { versionCodes: ['12'], status: 'halted', userFraction: 0.05 },
  ]);
});

test('saying "no" keeps the rollout running', async function declineHold() {
  const { sentReleases, holdCommand } = createRunningRollouts();

  await assert.rejects(
    runRolloutCommand({ ...holdCommand, ui: createQuietUi(false), yes: false }),
    { message: 'Cancelled.' },
  );
  assert.deepEqual(sentReleases, []);
});

test('rollout hold --json names the change and nothing else is printed', async function reportHold() {
  const { holdCommand } = createRunningRollouts();
  const printedLines: string[] = [];
  const shownLines: string[] = [];

  await runRolloutCommand({
    ...holdCommand,
    ui: createRecordingUi(true, shownLines),
    out(line) {
      printedLines.push(line);
    },
    isAgentReportRequested: true,
  });

  assert.deepEqual(shownLines, []);
  assert.deepEqual(printedLines, [
    `{
  "schemaVersion": 1,
  "command": "rollout",
  "action": "hold",
  "result": {
    "platform": "android",
    "action": "hold",
    "changed": true,
    "detail": "Track production: inProgress 11",
    "manualBlockers": []
  }
}`,
  ]);
});

test('a step launch cannot do shows what to do and the page where you do it', async function showManualStep() {
  const { holdCommand } = createRunningRollouts();
  const shownLines: string[] = [];

  await runRolloutCommand({
    ...holdCommand,
    action: 'schedule',
    ui: createRecordingUi(true, shownLines),
  });

  assert.deepEqual(shownLines.slice(1), [
    'warn: Schedule the Play rollout in Play Console — The Play API changes live track state; it has no endpoint to schedule a future rollout.',
    'step: Do it here: https://play.google.com/console',
    'outro: No store changes were needed.',
  ]);
});

test('rollout status --json shows both stores', async function reportStatus() {
  const { holdCommand } = createRunningRollouts();
  const printedLines: string[] = [];

  await runRolloutCommand({
    ...holdCommand,
    action: 'status',
    out(line) {
      printedLines.push(line);
    },
    isAgentReportRequested: true,
    async statusReader() {
      return {
        ios: null,
        android: { track: 'production', releases: [{ versionCodes: ['12'], status: 'halted' }] },
        androidTracks: [],
      };
    },
  });

  const statusReport = JSON.stringify(
    {
      schemaVersion: 1,
      command: 'rollout',
      action: 'status',
      ios: null,
      android: { track: 'production', releases: [{ versionCodes: ['12'], status: 'halted' }] },
    },
    null,
    2,
  );

  assert.deepEqual(printedLines, [statusReport]);
});
