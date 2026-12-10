import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { main, runCli } from '#src/cli/main';
import { createQuietUi } from '#src/cli/ui.fake';

test('runCli prints the command help', async function help(): Promise<void> {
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
  assert.match(printedHelp, /build\s+Build and sign a local IPA or AAB without uploading/);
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

test('runCli rejects --dry-run outside build, upload, sync, and migrate', async function badDryRun(): Promise<void> {
  await assert.rejects(
    function parseBadDryRun() {
      return runCli(['plan', '--dry-run']);
    },
    { message: '--dry-run is only available for build, upload, sync, and migrate.' },
  );
});

test('runCli dispatches build and upload separately with the selected config and platform', async function artifactCommands(t) {
  const projectPath = await mkdtemp(join(tmpdir(), 'launch-build-cli-'));
  t.after(() => rm(projectPath, { recursive: true, force: true }));
  const settingsPath = join(projectPath, 'launch.config.ts');
  const ios = {
    name: 'Demo',
    bundleId: 'com.demo.app',
    version: '1.0.0',
    buildNumber: 1,
    scheme: 'Demo',
    projectPath,
  };
  await writeFile(
    settingsPath,
    `export default ${JSON.stringify({ name: 'Demo', projectPath, ios })};`,
  );

  const args = ['build', '--config', settingsPath, '--platform', 'android', '--yes'];
  await assert.rejects(runCli(args), { message: 'launch.config.ts has no android block.' });
  await assert.rejects(runCli([...args, '--dry-run']), {
    message: 'launch.config.ts has no android block.',
  });

  const stopBeforePreflight = new Error('Stopped before upload preflight.');
  const ui = {
    ...createQuietUi(false),
    intro(message: string) {
      assert.equal(message, 'launch upload --dry-run');
      throw stopBeforePreflight;
    },
  };
  await assert.rejects(
    runCli(['upload', '--config', settingsPath, '--platform', 'ios', '--yes', '--dry-run'], { ui }),
    stopBeforePreflight,
  );
});

test('runCli asks migrate for eas or fastlane', async function badMigratedTool(): Promise<void> {
  await assert.rejects(
    function parseBadMigratedTool() {
      return runCli(['migrate', 'gradle']);
    },
    { message: 'migrate needs eas or fastlane.' },
  );
});

test('runCli rejects --force outside migrate', async function badForce(): Promise<void> {
  await assert.rejects(
    function parseBadForce() {
      return runCli(['plan', '--force']);
    },
    { message: '--force is only available for migrate.' },
  );
});

test('runCli rejects --out outside migrate', async function badOut(): Promise<void> {
  await assert.rejects(
    function parseBadOut() {
      return runCli(['plan', '--out', 'launch']);
    },
    { message: '--out is only available for migrate.' },
  );
});

test('runCli rejects --yes on a read-only command', async function badYes(): Promise<void> {
  await assert.rejects(
    function parseBadYes() {
      return runCli(['plan', '--yes']);
    },
    {
      message:
        '--yes is only available for build, upload, share, submit, release, reviews, rollout, sync, snapshot, adopt, testflight, and credentials.',
    },
  );
});

test('runCli asks for a snapshot action', async function badSnapshotAction(): Promise<void> {
  await assert.rejects(
    function parseBadSnapshotAction() {
      return runCli(['snapshot', 'undo']);
    },
    { message: 'snapshot needs list, diff, or restore.' },
  );
});

test('runCli asks restore for a snapshot ID', async function missingSnapshotId(): Promise<void> {
  await assert.rejects(
    function parseMissingSnapshotId() {
      return runCli(['snapshot', 'restore', '--yes']);
    },
    { message: 'snapshot restore needs a snapshot ID from launch snapshot list.' },
  );
});

test('runCli asks for a testflight action', async function badTestFlightAction(): Promise<void> {
  await assert.rejects(
    function runUnknownTestFlightAction() {
      return runCli(['testflight', 'undo']);
    },
    { message: 'testflight needs status, submit, feedback, or crash-log.' },
  );
});

test('runCli asks crash-log for a feedback ID', async function missingFeedbackId(): Promise<void> {
  await assert.rejects(
    function runCrashLogWithoutId() {
      return runCli(['testflight', 'crash-log', '--yes']);
    },
    { message: 'testflight crash-log needs a feedback ID from launch testflight feedback.' },
  );
});

test('runCli asks for a team action', async function badTeamAction(): Promise<void> {
  await assert.rejects(
    function runUnknownTeamAction() {
      return runCli(['team', '--json']);
    },
    { message: 'team needs users or sandbox-testers.' },
  );
});

test('runCli asks reports for a date', async function missingReportDate(): Promise<void> {
  await assert.rejects(
    function runSalesWithoutDate() {
      return runCli(['reports', 'sales', '--json']);
    },
    { message: 'reports sales needs a day (YYYY-MM-DD), month (YYYY-MM), or year (YYYY).' },
  );
});

test('runCli keeps team read only', async function teamRejectsYes(): Promise<void> {
  await assert.rejects(
    function runTeamWithYes() {
      return runCli(['team', 'users', '--yes']);
    },
    {
      message:
        '--yes is only available for build, upload, share, submit, release, reviews, rollout, sync, snapshot, adopt, testflight, and credentials.',
    },
  );
});

test('runCli rejects an invalid platform with a usage error', async function invalidPlatform(): Promise<void> {
  await assert.rejects(
    function parseBadPlatform() {
      return runCli(['upload', '--platform', 'windows']);
    },
    { message: '--platform needs ios or android.' },
  );
});

test('runCli rejects a missing config value', async function rejectMissingSettingsPath(): Promise<void> {
  await assert.rejects(
    function parseMissingSettingsPath() {
      return runCli(['doctor', '--config']);
    },
    { message: '--config needs a path.' },
  );
});

test('runCli rejects live status on other commands', async function badLive(): Promise<void> {
  await assert.rejects(
    function parseBadLive() {
      return runCli(['doctor', '--live']);
    },
    { message: '--live is only available for status.' },
  );
});

test('runCli rejects conflicting status modes', async function badStatusModes(): Promise<void> {
  await assert.rejects(
    function parseBothModes() {
      return runCli(['status', '--live', '--readiness']);
    },
    { message: 'Use --live or --readiness, not both.' },
  );
});

test('runCli rejects --from-track outside submit', async function badFromTrack(): Promise<void> {
  await assert.rejects(
    function parseBadFromTrack() {
      return runCli(['plan', '--from-track', 'beta']);
    },
    { message: '--from-track is only available for submit.' },
  );
});

test('runCli rejects --from-track without a track name', async function missingFromTrack(): Promise<void> {
  await assert.rejects(
    function parseMissingFromTrack() {
      return runCli(['submit', '--from-track']);
    },
    { message: '--from-track needs a Play track name.' },
  );
});

test('runCli lists complete among the rollout actions', async function badRolloutAction(): Promise<void> {
  await assert.rejects(
    function parseBadRolloutAction() {
      return runCli(['rollout', 'finish']);
    },
    { message: 'rollout needs status, hold, resume, complete, or schedule.' },
  );
});

test('runCli rejects --aab outside share', async function badAab(): Promise<void> {
  await assert.rejects(
    function parseBadAab() {
      return runCli(['upload', '--aab', 'app.aab']);
    },
    { message: '--aab is only available for share.' },
  );
});

test('runCli rejects --aab without a path', async function missingAab(): Promise<void> {
  await assert.rejects(
    function parseMissingAab() {
      return runCli(['share', '--aab']);
    },
    { message: '--aab needs a path.' },
  );
});

test('runCli rejects prices without an amount and a code', async function missingBasePrice(): Promise<void> {
  await assert.rejects(
    function parseMissingBasePrice() {
      return runCli(['prices', '0.99', '--platform', 'ios']);
    },
    { message: 'prices needs an amount and a territory or currency, such as 0.99 USA.' },
  );
});

test('runCli rejects prices without a platform', async function missingPricesPlatform(): Promise<void> {
  await assert.rejects(
    function parseMissingPricesPlatform() {
      return runCli(['prices', '0.99', 'USA']);
    },
    { message: 'prices needs --platform ios or android.' },
  );
});

test('runCli rejects an unknown reviews action', async function badReviewsAction(): Promise<void> {
  await assert.rejects(
    function parseBadReviewsAction() {
      return runCli(['reviews', 'delete', '--platform', 'ios']);
    },
    { message: 'reviews needs list, get, or reply.' },
  );
});

test('runCli rejects a reviews reply without the reply', async function missingReviewReply(): Promise<void> {
  await assert.rejects(
    function parseMissingReviewReply() {
      return runCli(['reviews', 'reply', 'review-1', '--platform', 'android']);
    },
    { message: 'reviews reply needs a review ID and the reply in quotes.' },
  );
});

test('runCli rejects reviews without a platform', async function missingReviewsPlatform(): Promise<void> {
  await assert.rejects(
    function parseMissingReviewsPlatform() {
      return runCli(['reviews', 'list']);
    },
    { message: 'reviews needs --platform ios or android.' },
  );
});

test('runCli asks for a credentials kind', async function badCredentialsKind(): Promise<void> {
  await assert.rejects(
    function runCredentialsWithoutKind() {
      return runCli(['credentials', '--json']);
    },
    { message: 'credentials needs certificates, profiles, devices, or keystore.' },
  );
});

test('runCli asks devices register for a name and a UDID', async function missingDeviceUdid(): Promise<void> {
  await assert.rejects(
    function registerDeviceWithoutUdid() {
      return runCli(['credentials', 'devices', 'register', 'Test iPhone']);
    },
    { message: 'credentials devices register needs a name and a UDID.' },
  );
});

test('runCli asks keystore import for a file', async function missingKeystoreFile(): Promise<void> {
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
