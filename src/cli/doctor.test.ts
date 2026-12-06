import assert from 'node:assert/strict';
import test from 'node:test';

import type { DoctorCheck } from '../doctor.ts';
import type { LaunchConfig } from '../launch-settings.ts';
import { readJson, readObject } from '../unknown-fields.ts';
import { runDoctorCommand } from './doctor.ts';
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
};

test('doctor --json emits a stable envelope and manual blockers', async function jsonDoctor(): Promise<void> {
  const messages: string[] = [];
  const checks: DoctorCheck[] = [
    { code: 'apple.key', label: 'Apple API key', status: 'ok', detail: 'Key K is available.' },
    { code: 'apple.app', label: 'App Store app', status: 'ok', detail: 'com.demo.app' },
  ];

  await runDoctorCommand({
    ui: rejectUi(),
    out(message) {
      messages.push(message);
    },
    json: true,
    config,
    async checks() {
      return checks;
    },
  });
  const doctorJson = readObject(readJson(messages[0] ?? '', 'doctor json'), 'doctor json');

  assert.equal(doctorJson['schemaVersion'], 1);
  assert.equal(doctorJson['command'], 'doctor');
  assert.equal(doctorJson['ok'], true);
  assert.deepEqual(doctorJson['checks'], checks);
  assert.ok(Array.isArray(doctorJson['manualBlockers']));
});

function rejectUi(): CliUi {
  return {
    intro() {
      throw new Error('doctor --json must not use the interactive UI.');
    },
    outro() {
      throw new Error('doctor --json must not use the interactive UI.');
    },
    info() {
      throw new Error('doctor --json must not use the interactive UI.');
    },
    warn() {
      throw new Error('doctor --json must not use the interactive UI.');
    },
    error() {
      throw new Error('doctor --json must not use the interactive UI.');
    },
    note() {
      throw new Error('doctor --json must not use the interactive UI.');
    },
    async text() {
      throw new Error('doctor --json must not use the interactive UI.');
    },
    async password() {
      throw new Error('doctor --json must not use the interactive UI.');
    },
    async select() {
      throw new Error('doctor --json must not use the interactive UI.');
    },
    async confirm() {
      throw new Error('doctor --json must not use the interactive UI.');
    },
  };
}
