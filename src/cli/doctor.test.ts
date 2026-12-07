import assert from 'node:assert/strict';
import test from 'node:test';

import type { DoctorCheck } from '#src/preflight/doctor';
import type { LaunchSettings } from '#src/settings/launch-settings';
import { parseDocument, requireFields } from '#src/unknown-fields';
import { runDoctorCommand } from '#src/cli/doctor';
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
};

test('doctor --json emits a stable envelope and manual blockers', async function emitDoctorEnvelope(): Promise<void> {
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
    isAgentReportRequested: true,
    settings,
    async checks() {
      return checks;
    },
  });
  const doctorReport = requireFields(
    parseDocument(messages[0] ?? '', 'doctor json'),
    'doctor json',
  );

  assert.equal(doctorReport['schemaVersion'], 1);
  assert.equal(doctorReport['command'], 'doctor');
  assert.equal(doctorReport['ok'], true);
  assert.deepEqual(doctorReport['checks'], checks);
  assert.ok(Array.isArray(doctorReport['manualBlockers']));
});

test('doctor groups passed checks and lists each problem on its own', async function printDoctorChecks(): Promise<void> {
  const printedSteps: string[] = [];
  const printedWarnings: string[] = [];
  const printedErrors: string[] = [];
  const printedOutros: string[] = [];
  const spinnerMessages: string[] = [];
  const checks: DoctorCheck[] = [
    { code: 'xcode', label: 'Xcode', status: 'ok', detail: 'Xcode 26.6' },
    { code: 'apple.key', label: 'Apple API key', status: 'ok', detail: 'Key K is available.' },
    {
      code: 'ios.project',
      label: 'iOS project',
      status: 'fail',
      detail: 'ios does not exist. Run npx expo prebuild to create it.',
    },
    {
      code: 'apple.manual',
      label: 'One-time Apple UI',
      status: 'warn',
      detail: 'Accept agreements.',
    },
  ];
  const ui: CliUi = {
    ...rejectUi(),
    intro() {},
    step(message) {
      printedSteps.push(message);
    },
    warn(message) {
      printedWarnings.push(message);
    },
    error(message) {
      printedErrors.push(message);
    },
    outro(message) {
      printedOutros.push(message);
    },
    async waitFor(message, load) {
      spinnerMessages.push(message);

      return load();
    },
  };

  await runDoctorCommand({
    ui,
    settings,
    async checks() {
      return checks;
    },
  });

  assert.deepEqual(spinnerMessages, ['Checking tools, keys, and stores']);
  assert.deepEqual(printedSteps, ['✓ Xcode: Xcode 26.6\n✓ Apple API key: Key K is available.']);
  assert.deepEqual(printedWarnings, ['One-time Apple UI: Accept agreements.']);
  assert.deepEqual(printedErrors, [
    'iOS project: ios does not exist. Run npx expo prebuild to create it.',
  ]);
  assert.deepEqual(printedOutros, ['1 check(s) need attention.']);
});

function rejectUi(): CliUi {
  return {
    intro() {
      throw new Error('doctor --json must not use the interactive UI.');
    },
    outro() {
      throw new Error('doctor --json must not use the interactive UI.');
    },
    step() {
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
    async askQuestion() {
      throw new Error('doctor --json must not use the interactive UI.');
    },
    async askOptionalQuestion() {
      throw new Error('doctor --json must not use the interactive UI.');
    },
    async askFilePath() {
      throw new Error('doctor --json must not use the interactive UI.');
    },
    async select() {
      throw new Error('doctor --json must not use the interactive UI.');
    },
    async chooseMany() {
      throw new Error('doctor --json must not use the interactive UI.');
    },
    async confirm() {
      throw new Error('doctor --json must not use the interactive UI.');
    },
    async waitFor() {
      throw new Error('doctor --json must not use the interactive UI.');
    },
  };
}
