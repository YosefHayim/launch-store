import assert from 'node:assert/strict';
import test from 'node:test';

import { parseAdoptArguments } from '#src/cli/adopt';
import { isUsageError } from '#src/cli/command-arguments';
import { parseCredentialsArguments } from '#src/cli/credentials/task';
import { parseDoctorArguments } from '#src/cli/doctor';
import { main, runCli } from '#src/cli/main';
import { parseMigrateArguments } from '#src/cli/migrate';
import { parsePricesArguments } from '#src/cli/prices';
import { parseReleaseArguments } from '#src/cli/release';
import { parseReportsArguments } from '#src/cli/reports';
import { parseReviewsArguments } from '#src/cli/reviews';
import { parseRolloutArguments } from '#src/cli/rollout';
import { parseShareArguments } from '#src/cli/share';
import { parseSnapshotArguments } from '#src/cli/snapshot';
import { parseStatusArguments } from '#src/cli/status';
import { parseSubmitArguments } from '#src/cli/submit';
import { parsePlanArguments, parseSyncArguments } from '#src/cli/sync';
import { parseTeamArguments } from '#src/cli/team';
import { parseTestFlightArguments } from '#src/cli/testflight';
import { parseUploadArguments } from '#src/cli/upload';
import { pickErrorMessage } from '#src/unknown-fields';

const EVERYDAY_FLAGS = ['--config', 'other.ts', '--yes', '--json'];

const EVERYDAY_CHOICES = {
  settingsPath: 'other.ts',
  yes: true,
  isAgentReportRequested: true,
};

test('a command asks before it changes a store unless --yes is given', function askByDefault(): void {
  assert.equal(parseUploadArguments([]).yes, false);
  assert.equal(parseUploadArguments(['-y']).yes, true);
  assert.equal(parseSubmitArguments([]).yes, false);
  assert.equal(parseReleaseArguments([]).yes, false);
  assert.equal(parseSyncArguments([]).yes, false);
  assert.equal(parseAdoptArguments([]).yes, false);
  assert.equal(parseShareArguments([]).yes, false);
  assert.equal(parseSnapshotArguments(['restore', 'snapshot-1']).yes, false);
  assert.equal(parseTestFlightArguments(['submit']).yes, false);
  assert.equal(parseCredentialsArguments(['certificates', 'create']).yes, false);
  assert.equal(parseRolloutArguments(['hold', '--platform', 'ios']).yes, false);
  assert.equal(
    parseReviewsArguments(['reply', 'review-1', 'Thanks!', '--platform', 'ios']).yes,
    false,
  );
});

test('upload takes a platform and a dry run', function readUploadFlags(): void {
  assert.deepEqual(
    parseUploadArguments(['--config', 'other.ts', '--platform', 'android', '--dry-run', '--yes']),
    { settingsPath: 'other.ts', platform: 'android', dryRun: true, yes: true },
  );
});

test('submit takes the Play version code and the track to promote from', function readSubmitFlags(): void {
  const submitFlags = ['--platform', 'android', '--version-code', '42', '--from-track', 'beta'];

  assert.deepEqual(parseSubmitArguments([...submitFlags, ...EVERYDAY_FLAGS]), {
    ...EVERYDAY_CHOICES,
    platform: 'android',
    versionCode: '42',
    fromTrack: 'beta',
  });
});

test('a version code must be a whole number', function rejectWrongVersionCode(): void {
  for (const versionCode of ['4.2', 'latest', '']) {
    assert.throws(
      function submitWrongVersionCode() {
        parseSubmitArguments(['--version-code', versionCode]);
      },
      { message: '--version-code needs a whole number.' },
    );
  }
});

test('release, adopt, share and doctor read their flags', function readSimpleCommandFlags(): void {
  assert.deepEqual(parseReleaseArguments(['--platform', 'ios', ...EVERYDAY_FLAGS]), {
    ...EVERYDAY_CHOICES,
    platform: 'ios',
  });
  assert.deepEqual(parseAdoptArguments(EVERYDAY_FLAGS), EVERYDAY_CHOICES);
  assert.deepEqual(parseShareArguments(['--aab', 'app.aab', ...EVERYDAY_FLAGS]), {
    ...EVERYDAY_CHOICES,
    aabPath: 'app.aab',
  });
  assert.deepEqual(parseDoctorArguments(['--config', 'other.ts', '--json']), {
    settingsPath: 'other.ts',
    isAgentReportRequested: true,
  });
});

test('status shows the live state or the readiness when asked', function readStatusFlags(): void {
  const liveStatus = parseStatusArguments(['--live', '--json']);
  const readinessStatus = parseStatusArguments(['--readiness', '--config', 'other.ts']);

  assert.equal(liveStatus.live, true);
  assert.equal(liveStatus.readiness, false);
  assert.equal(liveStatus.isAgentReportRequested, true);
  assert.equal(readinessStatus.live, false);
  assert.equal(readinessStatus.readiness, true);
  assert.equal(readinessStatus.settingsPath, 'other.ts');
});

test('plan and sync --dry-run change nothing; sync applies', function chooseBetweenPlanAndSync(): void {
  assert.equal(parsePlanArguments([]).command, 'plan');
  assert.equal(parseSyncArguments(['--dry-run']).command, 'plan');
  assert.deepEqual(parseSyncArguments(EVERYDAY_FLAGS), { ...EVERYDAY_CHOICES, command: 'sync' });
  assert.deepEqual(parsePlanArguments(['--config', 'other.ts', '--json']), {
    ...EVERYDAY_CHOICES,
    command: 'plan',
    yes: false,
  });
});

test('prices takes an amount, a code and a platform', function readPrices(): void {
  assert.deepEqual(
    parsePricesArguments(['0.99', 'USA', '--platform', 'ios', '--config', 'other.ts', '--json']),
    {
      basePrice: { amount: '0.99', priceCode: 'USA' },
      platform: 'ios',
      settingsPath: 'other.ts',
      isAgentReportRequested: true,
    },
  );
});

test('reviews lists, shows, or replies', function readReviewsTasks(): void {
  const platformFlags = ['--platform', 'android'];

  assert.deepEqual(parseReviewsArguments(['list', ...platformFlags]).reviewsTask, {
    action: 'list',
  });
  assert.deepEqual(parseReviewsArguments(['get', 'review-1', ...platformFlags]).reviewsTask, {
    action: 'get',
    reviewId: 'review-1',
  });
  assert.deepEqual(
    parseReviewsArguments(['reply', 'review-1', 'Thanks!', ...platformFlags, ...EVERYDAY_FLAGS]),
    {
      ...EVERYDAY_CHOICES,
      platform: 'android',
      reviewsTask: { action: 'reply', reviewId: 'review-1', replyComment: 'Thanks!' },
    },
  );
});

test('an unquoted reply is refused, not published as its first word', function refuseUnquotedReply(): void {
  assert.throws(
    function replyWithoutQuotes() {
      parseReviewsArguments(['reply', 'review-1', 'Great', 'app', '--platform', 'ios']);
    },
    { message: 'Unexpected word app. Put text with spaces in quotes.' },
  );
});

test('an empty reply is never published', function refuseEmptyReply(): void {
  assert.throws(
    function replyWithOnlySpaces() {
      parseReviewsArguments(['reply', 'review-1', '  ', '--platform', 'ios']);
    },
    { message: 'reviews reply needs a review ID and the reply in quotes.' },
  );
});

test('a word too many is refused by every command', async function refuseExtraWords(): Promise<void> {
  const commandsWithExtraWord = [
    ['init', 'extra'],
    ['doctor', 'extra'],
    ['upload', 'extra'],
    ['share', 'extra'],
    ['submit', 'extra'],
    ['release', 'extra'],
    ['status', 'extra'],
    ['plan', 'extra'],
    ['sync', 'extra'],
    ['adopt', 'extra'],
    ['prices', '0.99', 'USA', 'extra', '--platform', 'ios'],
    ['reviews', 'list', 'extra', '--platform', 'ios'],
    ['reviews', 'get', 'review-1', 'extra', '--platform', 'ios'],
    ['snapshot', 'list', 'extra'],
    ['snapshot', 'restore', 'snapshot-1', 'extra'],
    ['testflight', 'submit', 'extra'],
    ['testflight', 'crash-log', 'feedback-1', 'extra'],
    ['team', 'users', 'extra'],
    ['reports', 'sales', '2026-12', 'extra'],
    ['reports', 'finance', '2026-12', 'extra'],
    ['reports', 'vitals', 'extra'],
    ['rollout', 'complete', 'extra', '--platform', 'ios'],
    ['migrate', 'eas', 'extra'],
    ['credentials', 'certificates', 'create', 'extra'],
    ['credentials', 'certificates', 'revoke', 'certificate-1', 'extra'],
    ['credentials', 'profiles', 'create', 'extra'],
    ['credentials', 'profiles', 'delete', 'profile-1', 'extra'],
    ['credentials', 'devices', 'list', 'extra'],
    ['credentials', 'devices', 'register', 'Test iPhone', 'udid-1', 'extra'],
    ['credentials', 'devices', 'disable', 'device-1', 'extra'],
    ['credentials', 'keystore', 'create', 'extra'],
    ['credentials', 'keystore', 'import', 'upload.jks', 'extra'],
  ];

  await Promise.all(
    commandsWithExtraWord.map(async function refuseExtraWord(commandLine) {
      await assert.rejects(
        runCli(commandLine),
        function isExtraWordRefused(error) {
          return isUsageError(error) && pickErrorMessage(error).startsWith('Unexpected ');
        },
        commandLine.join(' '),
      );
    }),
  );
});

test('snapshot, testflight, team and reports read their task', function readTasks(): void {
  assert.deepEqual(parseSnapshotArguments(['restore', 'snapshot-1', ...EVERYDAY_FLAGS]), {
    ...EVERYDAY_CHOICES,
    snapshotTask: { action: 'restore', snapshotId: 'snapshot-1' },
  });
  assert.deepEqual(parseTestFlightArguments(['crash-log', 'feedback-1', ...EVERYDAY_FLAGS]), {
    ...EVERYDAY_CHOICES,
    testflightTask: { action: 'crash-log', feedbackId: 'feedback-1' },
  });
  assert.deepEqual(parseTeamArguments(['sandbox-testers', '--json']), {
    teamTask: { action: 'sandbox-testers' },
    isAgentReportRequested: true,
  });
  assert.deepEqual(
    parseReportsArguments(['finance', '2026-12', '--config', 'other.ts', '--json']),
    {
      reportsTask: { action: 'finance', reportDate: '2026-12' },
      settingsPath: 'other.ts',
      isAgentReportRequested: true,
    },
  );
});

test('credentials reads what to change for each kind', function readCredentialsTasks(): void {
  assert.deepEqual(
    parseCredentialsArguments(['certificates', 'revoke', 'certificate-1', ...EVERYDAY_FLAGS]),
    {
      ...EVERYDAY_CHOICES,
      credentialsTask: {
        kind: 'certificates',
        action: 'revoke',
        certificateId: 'certificate-1',
      },
    },
  );
  assert.deepEqual(parseCredentialsArguments(['profiles', 'delete', 'profile-1']).credentialsTask, {
    kind: 'profiles',
    action: 'delete',
    profileId: 'profile-1',
  });
  assert.deepEqual(
    parseCredentialsArguments(['devices', 'register', 'Test iPhone', 'udid-1']).credentialsTask,
    {
      kind: 'devices',
      action: 'register',
      deviceRegistration: { name: 'Test iPhone', udid: 'udid-1' },
    },
  );
  assert.deepEqual(parseCredentialsArguments(['devices', 'disable', 'device-1']).credentialsTask, {
    kind: 'devices',
    action: 'disable',
    deviceId: 'device-1',
  });
  assert.deepEqual(
    parseCredentialsArguments(['keystore', 'import', 'upload.jks']).credentialsTask,
    {
      kind: 'keystore',
      action: 'import',
      keystorePath: 'upload.jks',
    },
  );
});

test('a version code for an iOS rollout is a usage error, not ignored', function refuseIosVersionCode(): void {
  assert.throws(
    function parseIosVersionCode() {
      return parseRolloutArguments(['hold', '--platform', 'ios', '--version-code', '42']);
    },
    { message: '--version-code is for Android; an iOS rollout has none.' },
  );
});

test('rollout needs a platform to change a rollout but not to read it', function readRollout(): void {
  const rolloutFlags = ['--platform', 'android', '--version-code', '42'];

  assert.equal(parseRolloutArguments(['status']).platform, undefined);
  assert.deepEqual(parseRolloutArguments(['resume', ...rolloutFlags, ...EVERYDAY_FLAGS]), {
    ...EVERYDAY_CHOICES,
    action: 'resume',
    platform: 'android',
    versionCode: '42',
  });
  assert.throws(
    function holdWithoutPlatform() {
      parseRolloutArguments(['hold']);
    },
    { message: 'Choose a store: add --platform ios or --platform android.' },
  );
});

test('migrate replaces a settings file only with --force', function readMigrateFlags(): void {
  assert.deepEqual(parseMigrateArguments(['eas']), {
    migratedTool: 'eas',
    migrationTarget: { outFolder: null, dryRun: false, force: false },
    isAgentReportRequested: false,
  });
  assert.deepEqual(
    parseMigrateArguments(['fastlane', '--out', 'launch', '--dry-run', '--force', '--json']),
    {
      migratedTool: 'fastlane',
      migrationTarget: { outFolder: 'launch', dryRun: true, force: true },
      isAgentReportRequested: true,
    },
  );
});

test('a wrong word or flag stops with exit code 2', async function exitWithUsageError(t): Promise<void> {
  const printedErrors: string[] = [];

  t.mock.method(console, 'error', function collectError(message: string) {
    printedErrors.push(message);
  });
  t.after(function resetExitCode() {
    process.exitCode = undefined;
  });

  await main(['plan', '--yes']);
  assert.equal(process.exitCode, 2);

  process.exitCode = undefined;
  await main(['team', 'everyone']);
  assert.equal(process.exitCode, 2);
  assert.ok(printedErrors[0]?.startsWith("Usage error: Unknown option '--yes'"));
  assert.equal(printedErrors[1], 'Usage error: team needs users or sandbox-testers.');
});

test('--help after a command points to launch --help', async function pointToHelp(): Promise<void> {
  await assert.rejects(runCli(['doctor', '--help']), {
    message: 'Command help is not available; run launch --help.',
  });
});
