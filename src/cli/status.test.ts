import assert from 'node:assert/strict';
import test from 'node:test';

import type { LiveStatus } from '../live-status.ts';
import type { LaunchState } from '../launch-history.ts';
import type { LaunchConfig } from '../launch-settings.ts';
import { readJson, readObject } from '../unknown-fields.ts';
import { runStatusCommand } from './status.ts';
import type { CliUi } from './ui.ts';

const config: LaunchConfig = {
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

test('status --live --json includes local state, live state, and blockers', async function liveJson(): Promise<void> {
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
  };

  await runStatusCommand({
    ui: rejectUi(),
    out(message) {
      messages.push(message);
    },
    json: true,
    live: true,
    config,
    async stateReader() {
      return {} satisfies LaunchState;
    },
    async liveReader() {
      return live;
    },
  });
  const statusJson = readObject(readJson(messages[0] ?? '', 'status json'), 'status json');

  assert.equal(statusJson['schemaVersion'], 1);
  assert.equal(statusJson['command'], 'status');
  assert.equal(statusJson['mode'], 'live');
  assert.deepEqual(statusJson['live'], live);
  assert.ok(Array.isArray(statusJson['manualBlockers']));
});

test('status --readiness --json emits blockers without live calls', async function readinessJson(): Promise<void> {
  const messages: string[] = [];
  let liveCalls = 0;

  await runStatusCommand({
    ui: rejectUi(),
    out(message) {
      messages.push(message);
    },
    json: true,
    readiness: true,
    config,
    async stateReader() {
      return {} satisfies LaunchState;
    },
    async liveReader() {
      liveCalls += 1;

      return { ios: null, android: null };
    },
  });
  const statusJson = readObject(readJson(messages[0] ?? '', 'status json'), 'status json');

  assert.equal(statusJson['mode'], 'readiness');
  assert.equal(statusJson['live'], null);
  assert.equal(liveCalls, 0);
  assert.ok(Array.isArray(statusJson['manualBlockers']));
});

function rejectUi(): CliUi {
  return {
    intro() {
      throw new Error('status --json must not use the interactive UI.');
    },
    outro() {
      throw new Error('status --json must not use the interactive UI.');
    },
    info() {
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
    async text() {
      throw new Error('status --json must not use the interactive UI.');
    },
    async password() {
      throw new Error('status --json must not use the interactive UI.');
    },
    async select() {
      throw new Error('status --json must not use the interactive UI.');
    },
    async confirm() {
      throw new Error('status --json must not use the interactive UI.');
    },
  };
}
