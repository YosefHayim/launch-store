import assert from 'node:assert/strict';
import test from 'node:test';

import type { LiveStatus } from '#src/release/live-status';
import type { LaunchHistory } from '#src/release/launch-history';
import type { LaunchSettings } from '#src/settings/launch-settings';
import { parseDocument, requireFields } from '#src/unknown-fields';
import { runStatusCommand } from '#src/cli/status';
import type { CliUi } from '#src/cli/ui';

const settings: LaunchSettings = {
  name: 'Demo',
  projectPath: '.',
  ios: {
    name: 'Demo',
    bundleId: 'com.demo.app',
    version: '1.0.0',
    buildNumber: 1,
    scheme: 'Demo',
    projectPath: '.',
  },
  android: {
    name: 'Demo',
    packageName: 'com.demo.app',
    version: '1.0.0',
    versionCode: 1,
    track: 'production',
    projectPath: '.',
  },
};

test('status --live --json includes local state, live state, and blockers', async function emitLiveStatusEnvelope(): Promise<void> {
  const messages: string[] = [];
  const live: LiveStatus = {
    ios: {
      appId: 'app-1',
      version: '1.0.0',
      appStoreState: 'PREPARE_FOR_SUBMISSION',
      releaseType: 'AFTER_APPROVAL',
      buildNumber: '4',
      buildProcessingState: 'VALID',
      reviewState: null,
      phasedReleaseState: null,
    },
    android: { track: 'production', releases: [] },
    androidTracks: [
      { track: 'production', releases: [] },
      { track: 'internal', releases: [{ versionCodes: ['12'], status: 'completed' }] },
    ],
  };

  await runStatusCommand({
    ui: rejectUi(),
    out(message) {
      messages.push(message);
    },
    isAgentReportRequested: true,
    live: true,
    settings,
    async historyReader() {
      return {} satisfies LaunchHistory;
    },
    async liveReader() {
      return live;
    },
  });
  const statusReport = requireFields(
    parseDocument(messages[0] ?? '', 'status json'),
    'status json',
  );

  assert.equal(statusReport['schemaVersion'], 1);
  assert.equal(statusReport['command'], 'status');
  assert.equal(statusReport['mode'], 'live');
  assert.deepEqual(statusReport['live'], live);
  assert.ok(Array.isArray(statusReport['manualBlockers']));
});

test('status --readiness drops a manual step once its check passes', async function dropFinishedSteps(): Promise<void> {
  const messages: string[] = [];
  let liveCalls = 0;

  await runStatusCommand({
    ui: rejectUi(),
    out(message) {
      messages.push(message);
    },
    isAgentReportRequested: true,
    readiness: true,
    settings,
    async historyReader() {
      return {} satisfies LaunchHistory;
    },
    async liveReader() {
      liveCalls += 1;

      return { ios: null, android: null, androidTracks: null };
    },
    async checks() {
      return [
        { code: 'apple.key', label: 'Apple API key', status: 'ok', detail: 'Key K is available.' },
        { code: 'apple.app', label: 'App Store app', status: 'fail', detail: 'No app.' },
      ];
    },
  });
  const statusReport = requireFields(
    parseDocument(messages[0] ?? '', 'status json'),
    'status json',
  );

  assert.equal(statusReport['mode'], 'readiness');
  assert.equal(statusReport['live'], null);
  assert.equal(liveCalls, 0);

  const listedBlockers = JSON.stringify(statusReport['manualBlockers']);

  assert.equal(listedBlockers.includes('ASC_API_KEY'), false);
  assert.ok(listedBlockers.includes('APP_RECORD'));
});

function rejectUi(): CliUi {
  return {
    intro() {
      throw new Error('status --json must not use the interactive UI.');
    },
    outro() {
      throw new Error('status --json must not use the interactive UI.');
    },
    step() {
      throw new Error('status --json must not use the interactive UI.');
    },
    warn() {
      throw new Error('status --json must not use the interactive UI.');
    },
    error() {
      throw new Error('status --json must not use the interactive UI.');
    },
    note() {
      throw new Error('status --json must not use the interactive UI.');
    },
    async askQuestion() {
      throw new Error('status --json must not use the interactive UI.');
    },
    async askOptionalQuestion() {
      throw new Error('status --json must not use the interactive UI.');
    },
    async askFilePath() {
      throw new Error('status --json must not use the interactive UI.');
    },
    async select() {
      throw new Error('status --json must not use the interactive UI.');
    },
    async chooseMany() {
      throw new Error('status --json must not use the interactive UI.');
    },
    async confirm() {
      throw new Error('status --json must not use the interactive UI.');
    },
    async waitFor() {
      throw new Error('status --json must not use the interactive UI.');
    },
  };
}
