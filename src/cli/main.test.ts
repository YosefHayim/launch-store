import assert from 'node:assert/strict';
import test from 'node:test';

import { main, runCli } from '#src/cli/main';

test('--help prints the commands', async function help(): Promise<void> {
  const lines: string[] = [];
  await runCli(['--help'], {
    out(message) {
      lines.push(message);
    },
  });

  // Help is printed as one string, so it lands in the first captured line.
  const printedHelp = lines[0] ?? '';

  assert.ok(printedHelp.includes('launch'));
  assert.ok(printedHelp.includes('init'));
  assert.ok(printedHelp.includes('doctor'));
  assert.ok(printedHelp.includes('upload'));
  assert.ok(printedHelp.includes('release'));
  assert.ok(printedHelp.includes('status'));
  assert.ok(printedHelp.includes('--json'));
  assert.ok(printedHelp.includes('--live'));
  assert.ok(printedHelp.includes('--readiness'));
  assert.ok(printedHelp.includes('plan'));
  assert.ok(printedHelp.includes('sync'));
  assert.ok(printedHelp.includes('prices'));
  assert.ok(printedHelp.includes('reviews reply'));
  assert.ok(printedHelp.includes('credentials keystore'));
  assert.ok(printedHelp.includes('migrate eas|fastlane'));
});

test('--dry-run works only with upload, sync, and migrate', async function badDryRun(): Promise<void> {
  await assert.rejects(
    function parseBadDryRun() {
      return runCli(['plan', '--dry-run']);
    },
    { code: 'ERR_PARSE_ARGS_UNKNOWN_OPTION' },
  );
});

test('migrate needs eas or fastlane', async function badMigratedTool(): Promise<void> {
  await assert.rejects(
    function parseBadMigratedTool() {
      return runCli(['migrate', 'gradle']);
    },
    { message: 'migrate needs eas or fastlane.' },
  );
});

test('--force works only with migrate', async function badForce(): Promise<void> {
  await assert.rejects(
    function parseBadForce() {
      return runCli(['plan', '--force']);
    },
    { code: 'ERR_PARSE_ARGS_UNKNOWN_OPTION' },
  );
});

test('--out works only with migrate', async function badOut(): Promise<void> {
  await assert.rejects(
    function parseBadOut() {
      return runCli(['plan', '--out', 'launch']);
    },
    { code: 'ERR_PARSE_ARGS_UNKNOWN_OPTION' },
  );
});

test('--yes is refused on a read-only command', async function badYes(): Promise<void> {
  await assert.rejects(
    function parseBadYes() {
      return runCli(['plan', '--yes']);
    },
    { code: 'ERR_PARSE_ARGS_UNKNOWN_OPTION' },
  );
});

test('snapshot needs list, diff, or restore', async function badSnapshotAction(): Promise<void> {
  await assert.rejects(
    function parseBadSnapshotAction() {
      return runCli(['snapshot', 'undo']);
    },
    { message: 'snapshot needs list, diff, or restore.' },
  );
});

test('snapshot restore needs a snapshot ID', async function missingSnapshotId(): Promise<void> {
  await assert.rejects(
    function parseMissingSnapshotId() {
      return runCli(['snapshot', 'restore', '--yes']);
    },
    { message: 'snapshot restore needs a snapshot ID from launch snapshot list.' },
  );
});

test('testflight needs status, submit, feedback, or crash-log', async function badTestFlightAction(): Promise<void> {
  await assert.rejects(
    function runUnknownTestFlightAction() {
      return runCli(['testflight', 'undo']);
    },
    { message: 'testflight needs status, submit, feedback, or crash-log.' },
  );
});

test('testflight crash-log needs a feedback ID', async function missingFeedbackId(): Promise<void> {
  await assert.rejects(
    function runCrashLogWithoutId() {
      return runCli(['testflight', 'crash-log', '--yes']);
    },
    { message: 'testflight crash-log needs a feedback ID from launch testflight feedback.' },
  );
});

test('team needs users or sandbox-testers', async function badTeamAction(): Promise<void> {
  await assert.rejects(
    function runUnknownTeamAction() {
      return runCli(['team', '--json']);
    },
    { message: 'team needs users or sandbox-testers.' },
  );
});

test('a sales report needs a day, month, or year', async function missingReportDate(): Promise<void> {
  await assert.rejects(
    function runSalesWithoutDate() {
      return runCli(['reports', 'sales', '--json']);
    },
    { message: 'reports sales needs a day (YYYY-MM-DD), month (YYYY-MM), or year (YYYY).' },
  );
});

test('team only reads, so it refuses --yes', async function teamRejectsYes(): Promise<void> {
  await assert.rejects(
    function runTeamWithYes() {
      return runCli(['team', 'users', '--yes']);
    },
    { code: 'ERR_PARSE_ARGS_UNKNOWN_OPTION' },
  );
});

test('the platform must be ios or android', async function invalidPlatform(): Promise<void> {
  await assert.rejects(
    function parseBadPlatform() {
      return runCli(['upload', '--platform', 'windows']);
    },
    { message: '--platform needs ios or android.' },
  );
});

test('--config needs a path', async function rejectMissingSettingsPath(): Promise<void> {
  await assert.rejects(
    function parseMissingSettingsPath() {
      return runCli(['doctor', '--config']);
    },
    { code: 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE' },
  );
});

test('--live works only with status', async function badLive(): Promise<void> {
  await assert.rejects(
    function parseBadLive() {
      return runCli(['doctor', '--live']);
    },
    { code: 'ERR_PARSE_ARGS_UNKNOWN_OPTION' },
  );
});

test('status takes --live or --readiness, not both', async function badStatusModes(): Promise<void> {
  await assert.rejects(
    function parseBothModes() {
      return runCli(['status', '--live', '--readiness']);
    },
    { message: 'Use --live or --readiness, not both.' },
  );
});

test('--from-track works only with submit', async function badFromTrack(): Promise<void> {
  await assert.rejects(
    function parseBadFromTrack() {
      return runCli(['plan', '--from-track', 'beta']);
    },
    { code: 'ERR_PARSE_ARGS_UNKNOWN_OPTION' },
  );
});

test('--from-track needs a track name', async function missingFromTrack(): Promise<void> {
  await assert.rejects(
    function parseMissingFromTrack() {
      return runCli(['submit', '--from-track']);
    },
    { code: 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE' },
  );
});

test('rollout needs status, hold, resume, complete, or schedule', async function badRolloutAction(): Promise<void> {
  await assert.rejects(
    function parseBadRolloutAction() {
      return runCli(['rollout', 'finish']);
    },
    { message: 'rollout needs status, hold, resume, complete, or schedule.' },
  );
});

test('--aab works only with share', async function badAab(): Promise<void> {
  await assert.rejects(
    function parseBadAab() {
      return runCli(['upload', '--aab', 'app.aab']);
    },
    { code: 'ERR_PARSE_ARGS_UNKNOWN_OPTION' },
  );
});

test('--aab needs a path', async function missingAab(): Promise<void> {
  await assert.rejects(
    function parseMissingAab() {
      return runCli(['share', '--aab']);
    },
    { code: 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE' },
  );
});

test('prices needs an amount and a territory or currency', async function missingBasePrice(): Promise<void> {
  await assert.rejects(
    function parseMissingBasePrice() {
      return runCli(['prices', '0.99', '--platform', 'ios']);
    },
    { message: 'prices needs an amount and a territory or currency, such as 0.99 USA.' },
  );
});

test('prices needs a platform', async function missingPricesPlatform(): Promise<void> {
  await assert.rejects(
    function parseMissingPricesPlatform() {
      return runCli(['prices', '0.99', 'USA']);
    },
    { message: 'Choose a store: add --platform ios or --platform android.' },
  );
});

test('reviews needs list, get, or reply', async function badReviewsAction(): Promise<void> {
  await assert.rejects(
    function parseBadReviewsAction() {
      return runCli(['reviews', 'delete', '--platform', 'ios']);
    },
    { message: 'reviews needs list, get, or reply.' },
  );
});

test('reviews reply needs the text of the reply', async function missingReviewReply(): Promise<void> {
  await assert.rejects(
    function parseMissingReviewReply() {
      return runCli(['reviews', 'reply', 'review-1', '--platform', 'android']);
    },
    { message: 'reviews reply needs a review ID and the reply in quotes.' },
  );
});

test('reviews needs a platform', async function missingReviewsPlatform(): Promise<void> {
  await assert.rejects(
    function parseMissingReviewsPlatform() {
      return runCli(['reviews', 'list']);
    },
    { message: 'Choose a store: add --platform ios or --platform android.' },
  );
});

test('credentials needs certificates, profiles, devices, or keystore', async function badCredentialsKind(): Promise<void> {
  await assert.rejects(
    function runCredentialsWithoutKind() {
      return runCli(['credentials', '--json']);
    },
    { message: 'credentials needs certificates, profiles, devices, or keystore.' },
  );
});

test('registering a device needs a name and a UDID', async function missingDeviceUdid(): Promise<void> {
  await assert.rejects(
    function registerDeviceWithoutUdid() {
      return runCli(['credentials', 'devices', 'register', 'Test iPhone']);
    },
    { message: 'credentials devices register needs a name and a UDID.' },
  );
});

test('importing a keystore needs a file', async function missingKeystoreFile(): Promise<void> {
  await assert.rejects(
    function importKeystoreWithoutFile() {
      return runCli(['credentials', 'keystore', 'import', '--yes']);
    },
    { message: 'credentials keystore import needs a keystore file.' },
  );
});

test('main prints an error without the terminal codes it holds', async function printPlainError(t): Promise<void> {
  const printedErrors: string[] = [];

  t.mock.method(console, 'error', function collectError(message: string) {
    printedErrors.push(message);
  });
  t.after(function resetExitCode() {
    process.exitCode = undefined;
  });
  await main(['\u001b[2Jdemo\u202E']);

  const printedError = printedErrors[0] ?? '';

  assert.equal(printedErrors.length, 1);
  assert.ok(printedError.includes('[2Jdemo'));
  assert.ok(!printedError.includes('\u001b'));
  assert.ok(!printedError.includes('\u202E'));
});
