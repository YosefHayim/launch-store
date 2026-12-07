// All external tools go through one runner so the release flow is testable.

import { spawn } from 'node:child_process';

export interface CommandRunSettings {
  cwd?: string;
  environment?: Record<string, string>;
  /** Written to the command's stdin, which is then closed. Use it for secrets, never arguments. */
  stdin?: string;
}

export interface CommandStreams {
  stdout: string;
  stderr: string;
}

export interface CommandRunner {
  run(
    command: string,
    commandArguments: readonly string[],
    runSettings?: CommandRunSettings,
  ): Promise<CommandStreams>;
}

export function createCommandError(command: string, code: number | null, stderr: string): Error {
  return Object.assign(new Error(`${command} exited ${String(code)}. ${stderr.trim()}`), {
    exitCode: code,
  });
}

export function pickCommandExitCode(error: unknown): number | null {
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

export const childProcessRunner: CommandRunner = {
  async run(command, commandArguments, runSettings) {
    return new Promise<CommandStreams>(function settle(resolve, reject) {
      const child = spawn(command, [...commandArguments], {
        cwd: runSettings?.cwd,
        env: { ...process.env, ...runSettings?.environment },
      });
      let stdout = '';
      let stderr = '';
      const stdinLines = runSettings?.stdin ?? null;
      const hasStdinLines = stdinLines != null;

      // A command that exits before it reads stdin closes the pipe. The close event below
      // reports its exit code, which says more than the pipe error does.
      child.stdin.on('error', function waitForExitCode(): void {});

      if (hasStdinLines) {
        child.stdin.end(stdinLines);
      }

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
          reject(createCommandError(command, code, stderr));

          return;
        }

        resolve({ stdout, stderr });
      });
    });
  },
};
