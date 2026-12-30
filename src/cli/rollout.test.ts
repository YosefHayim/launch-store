import assert from 'node:assert/strict';
import test from 'node:test';

import { runRolloutCommand, type RolloutCommandRequest } from '#src/cli/rollout';
import { createQuietUi, createRecordingUi } from '#src/cli/ui.fake';
import { createFakePlayClient } from '#src/google-play/play-edit.fake';
import { DEMO_ANDROID_APP, DEMO_PROJECT } from '#src/settings/demo-app.fake';

/** An Android app with two running rollouts, and what Google Play received. */
function createRunningRollouts() {
  const play = createFakePlayClient([
    { versionCodes: ['11'], status: 'inProgress', userFraction: 0.5 },
    { versionCodes: ['12'], status: 'inProgress', userFraction: 0.05 },
  ]);
  const holdCommand: RolloutCommandRequest = {
    ui: createQuietUi(true),
    action: 'hold',
    platform: 'android',
    versionCode: '12',
    yes: true,
    settings: {
      ...DEMO_PROJECT,
      android: { ...DEMO_ANDROID_APP, versionCode: 12 },
    },
    dependencies: {
      async loadServiceAccountKey() {
        return '{}';
      },
      createPlayEditClient() {
        return play.client;
      },
    },
  };

  return { play, holdCommand };
}

test('--version-code picks the Play release that is changed', async function holdChosenRelease() {
  const { play, holdCommand } = createRunningRollouts();

  await runRolloutCommand(holdCommand);

  assert.deepEqual(play.trackUpdates, [
    {
      track: 'production',
      releases: [
        { versionCodes: ['11'], status: 'inProgress', userFraction: 0.5 },
        { versionCodes: ['12'], status: 'halted', userFraction: 0.05 },
      ],
    },
  ]);
});

test('saying "no" keeps the rollout running', async function declineHold() {
  const { play, holdCommand } = createRunningRollouts();

  await assert.rejects(
    runRolloutCommand({ ...holdCommand, ui: createQuietUi(false), yes: false }),
    { message: 'Cancelled.' },
  );
  assert.deepEqual(play.trackUpdates, []);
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
