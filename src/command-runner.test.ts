import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';

import { type CommandRunSettings, childProcessRunner } from '#src/command-runner';
import { pickErrorMessage } from '#src/unknown-fields';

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

  it('shows the last lines a failed command printed, before its error output', async function showLastLines() {
    const printFiftyLinesAndFail = [
      'const lineNumbers = Array.from({ length: 51 }).keys();',
      'for (const lineNumber of lineNumbers) { console.log("line " + lineNumber + " of 50"); }',
      'console.error("BUILD FAILED");',
      'process.exitCode = 1;',
    ].join('\n');
    const failureMessage = await readFailureMessage(printFiftyLinesAndFail);

    assert.ok(failureMessage.includes('line 50 of 50\nBUILD FAILED'));
    assert.ok(failureMessage.includes('line 11 of 50'));
    assert.ok(!failureMessage.includes('line 10 of 50'));
  });

  it('keeps the shown output short when a failed command prints one huge line', async function capHugeLine() {
    const failureMessage = await readFailureMessage(
      'console.log("x".repeat(20_000) + "the reason"); process.exitCode = 1;',
    );

    assert.ok(failureMessage.includes('the reason'));
    assert.ok(failureMessage.length < 5_000);
  });

  it('shows the last output of a command stopped at its time limit', async function showOutputOfStoppedCommand() {
    const failureMessage = await readFailureMessage(
      'console.log("Installing pods"); setTimeout(function wait() {}, 60_000);',
      { timeLimitMs: 2_000 },
    );

    assert.ok(failureMessage.includes('Installing pods'));
  });

  it('never shows a password handed to a failed command', async function hidePassword() {
    const printPasswordAndFail = [
      'console.log("normal " + process.env.LAUNCH_KEYTOOL_STORE_PASSWORD);',
      'console.error("error " + process.env.LAUNCH_KEYTOOL_STORE_PASSWORD);',
      'process.exitCode = 1;',
    ].join('\n');
    const failureMessage = await readFailureMessage(printPasswordAndFail, {
      environment: { LAUNCH_KEYTOOL_STORE_PASSWORD: 'made-up-password', LAUNCH_EMPTY: '' },
    });

    assert.ok(failureMessage.includes('normal [hidden]\nerror [hidden]'));
  });

  it('hides a token of the shell that a build tool prints when it fails', async function hideShellToken() {
    process.env['DEMO_UPLOAD_TOKEN'] = 'made-up-shell-token';

    try {
      const failureMessage = await readFailureMessage(
        'console.log("export DEMO_UPLOAD_TOKEN=" + process.env.DEMO_UPLOAD_TOKEN); process.exitCode = 1;',
      );

      assert.ok(failureMessage.includes('export DEMO_UPLOAD_TOKEN=[hidden]'));
    } finally {
      delete process.env['DEMO_UPLOAD_TOKEN'];
    }
  });

  it('shows no normal output of a command that got a secret on stdin', async function hideOutputAfterStdin() {
    const failureMessage = await readFailureMessage(
      'process.stdin.pipe(process.stdout); process.exitCode = 1;',
      { stdin: 'made-up-secret' },
    );

    assert.ok(!failureMessage.includes('made-up-secret'));
  });

  it('shows no normal output of a command that prints a secret', async function hideSecretOutput() {
    const failureMessage = await readFailureMessage(
      'console.log("made-up-secret"); process.exitCode = 1;',
      { printsSecret: true },
    );

    assert.ok(!failureMessage.includes('made-up-secret'));
  });

  async function readFailureMessage(
    script: string,
    runSettings?: CommandRunSettings,
  ): Promise<string> {
    try {
      await childProcessRunner.run(process.execPath, ['-e', script], runSettings);
    } catch (error) {
      return pickErrorMessage(error);
    }

    return assert.fail('The command did not fail.');
  }
});
