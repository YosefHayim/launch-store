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
  if (error instanceof Error && 'exitCode' in error && typeof error.exitCode == 'number') {
    return error.exitCode;
  }

  return null;
}

export const systemRunner: CommandRunner = {
  async run(command, args, options) {
    return new Promise<CommandResult>(function settle(resolve, reject) {
      const child = spawn(command, [...args], {
        cwd: options?.cwd,
        env: buildEnvironment(options?.env),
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
        if (code != 0) {
          reject(commandError(command, code, stderr));

          return;
        }

        resolve({ stdout, stderr });
      });
    });
  },
};

export async function runChecked(
  runner: CommandRunner,
  command: string,
  args: readonly string[],
  options?: CommandOptions,
): Promise<string> {
  const result = await runner.run(command, args, options);

  return result.stdout.trim();
}

function buildEnvironment(overrides: Record<string, string> | undefined): NodeJS.ProcessEnv {
  if (overrides == null) {
    return { ...process.env };
  }

  return { ...process.env, ...overrides };
}
