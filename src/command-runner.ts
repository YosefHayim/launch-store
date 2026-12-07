// All external tools go through one runner so the release flow is testable.

import { spawn } from 'node:child_process';

export interface CommandOptions {
  cwd?: string;
  env?: Record<string, string>;
}

export interface CommandResult {
  stdout: string;
  stderr: string;
}

export interface CommandRunner {
  run(command: string, args: readonly string[], options?: CommandOptions): Promise<CommandResult>;
}

export function commandError(command: string, code: number | null, stderr: string): Error {
  return Object.assign(new Error(`${command} exited ${String(code)}. ${stderr.trim()}`), {
    exitCode: code,
  });
}

export function commandExitCode(error: unknown): number | null {
  const hasExitCodeField = error instanceof Error && 'exitCode' in error;

  if (!hasExitCodeField) {
    return null;
  }

  const exitCode = error.exitCode;
  const isNumericExitCode = typeof exitCode == 'number';

  if (!isNumericExitCode) {
    return null;
  }

  return exitCode;
}

export const systemRunner: CommandRunner = {
  async run(command, args, options) {
    return new Promise<CommandResult>(function settle(resolve, reject) {
      const child = spawn(command, [...args], {
        cwd: options?.cwd,
        env: { ...process.env, ...options?.env },
      });
      let stdout = '';
      let stderr = '';

      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');

      child.stdout.on('data', function collectOut(chunk: string): void {
        stdout += chunk;
      });

      child.stderr.on('data', function collectErr(chunk: string): void {
        stderr += chunk;
      });

      child.once('error', reject);

      child.once('close', function finish(code: number | null): void {
        const isSuccessfulExit = code == 0;

        if (!isSuccessfulExit) {
          reject(commandError(command, code, stderr));

          return;
        }

        resolve({ stdout, stderr });
      });
    });
  },
};
