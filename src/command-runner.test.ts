import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';

import { childProcessRunner } from '#src/command-runner';

// Starts a child that keeps the shared stdout open for 5 seconds, then waits a minute itself.
const START_LINGERING_CHILD = [
  "const { spawn } = require('node:child_process');",
  "spawn(process.execPath, ['-e', 'setTimeout(function wait() {}, 5_000);'], { stdio: 'inherit' });",
  'setTimeout(function wait() {}, 60_000);',
].join('\n');

// Prints the two LAUNCH_ variables the child can see, or "missing".
const PRINT_LAUNCH_VARIABLES = [
  "const appleKey = process.env.LAUNCH_APPLE_PRIVATE_KEY ?? 'missing';",
  "const storePassword = process.env.LAUNCH_KEYTOOL_STORE_PASSWORD ?? 'missing';",
  'console.log(appleKey + " " + storePassword);',
].join('\n');

describe('childProcessRunner', function commandRunner() {
  const savedAppleKey = process.env['LAUNCH_APPLE_PRIVATE_KEY'];

  afterEach(function restoreAppleKey() {
    const hadAppleKey = savedAppleKey != null;

    if (hadAppleKey) {
      process.env['LAUNCH_APPLE_PRIVATE_KEY'] = savedAppleKey;

      return;
    }

    delete process.env['LAUNCH_APPLE_PRIVATE_KEY'];
  });

  it('keeps LAUNCH_ secrets of the shell away from child commands', async function dropLaunchSecrets() {
    process.env['LAUNCH_APPLE_PRIVATE_KEY'] = 'shell-secret';

    const childStreams = await childProcessRunner.run(process.execPath, [
      '-e',
      PRINT_LAUNCH_VARIABLES,
    ]);

    assert.equal(childStreams.stdout.trim(), 'missing missing');
  });

  it('passes a LAUNCH_ variable that the caller hands over on purpose', async function passChosenVariable() {
    const childStreams = await childProcessRunner.run(
      process.execPath,
      ['-e', PRINT_LAUNCH_VARIABLES],
      {
        environment: { LAUNCH_KEYTOOL_STORE_PASSWORD: 'chosen' },
      },
    );

    assert.equal(childStreams.stdout.trim(), 'missing chosen');
  });

  it('closes stdin so a command that reads it does not wait forever', async function closeStdin() {
    const childStreams = await childProcessRunner.run(
      process.execPath,
      [
        '-e',
        "process.stdin.on('end', function printDone() { console.log('done'); }); process.stdin.resume();",
      ],
      { stdin: '', timeLimitMs: 10_000 },
    );

    assert.equal(childStreams.stdout.trim(), 'done');
  });

  it('stops a command that runs past its time limit', async function stopSlowCommand() {
    await assert.rejects(
      childProcessRunner.run(process.execPath, ['-e', 'setTimeout(function wait() {}, 60_000);'], {
        timeLimitMs: 200,
      }),
      { message: /ran longer than 200 ms and was stopped\./ },
    );
  });

  it('stops at the time limit even when a started process still holds the output', async function stopDespiteLingeringChild() {
    const startedAt = Date.now();

    await assert.rejects(
      childProcessRunner.run(process.execPath, ['-e', START_LINGERING_CHILD], {
        timeLimitMs: 500,
      }),
      { message: /ran longer than 500 ms and was stopped\./ },
    );

    const waitedMs = Date.now() - startedAt;

    assert.ok(waitedMs < 3_000, `The runner waited ${String(waitedMs)} ms.`);
  });

  it('reports a failing exit code', async function reportExitCode() {
    await assert.rejects(childProcessRunner.run(process.execPath, ['-e', 'process.exit(3)']), {
      message: /exited 3\./,
    });
  });
});
