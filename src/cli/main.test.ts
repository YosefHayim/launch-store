import assert from 'node:assert/strict';
import test from 'node:test';

import { runCli } from './main.ts';

test('runCli prints the four-command help', async function help(): Promise<void> {
  const lines: string[] = [];
  await runCli(['--help'], {
    out(message) {
      lines.push(message);
    },
  });

  // Help is printed as one string, so it lands in the first captured line.
  assert.match(lines[0] ?? '', /launch/);
  assert.match(lines[0] ?? '', /init/);
  assert.match(lines[0] ?? '', /doctor/);
  assert.match(lines[0] ?? '', /ship/);
  assert.match(lines[0] ?? '', /status/);
  assert.match(lines[0] ?? '', /--json/);
  assert.match(lines[0] ?? '', /--live/);
  assert.match(lines[0] ?? '', /--readiness/);
});

test('runCli rejects an invalid platform with a usage error', async function invalidPlatform(): Promise<void> {
  await assert.rejects(function parseBadPlatform() {
    return runCli(['ship', '--platform', 'windows']);
  }, /--platform needs ios or android/);
});

test('runCli rejects a missing config value', async function rejectMissingSettingsPath(): Promise<void> {
  await assert.rejects(function parseMissingSettingsPath() {
    return runCli(['doctor', '--config']);
  }, /--config needs a path/);
});

test('runCli rejects live status on other commands', async function badLive(): Promise<void> {
  await assert.rejects(function parseBadLive() {
    return runCli(['doctor', '--live']);
  }, /--live is only available for status/);
});

test('runCli rejects conflicting status modes', async function badStatusModes(): Promise<void> {
  await assert.rejects(function parseBothModes() {
    return runCli(['status', '--live', '--readiness']);
  }, /Use --live or --readiness/);
});
