// All external tools go through one runner so the release flow is testable.

import { spawn } from 'node:child_process';

export interface CommandRunSettings {
  cwd?: string;
  environment?: Record<string, string>;
  /** Written to the command's stdin, which is then closed. Use it for secrets, never arguments. */
  stdin?: string;
  /** Stops the command with SIGTERM once it runs longer than this. */
  timeLimitMs?: number;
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
        env: { ...listInheritedEnvironment(), ...runSettings?.environment },
        timeout: runSettings?.timeLimitMs,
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

      // Waits for exit, not close: close also waits for processes the command started that
      // still hold its pipes, such as a package install, so it could come long after the limit.
      child.once('exit', function stopAtTimeLimit(): void {
        // spawn stops a command that runs past its timeout with child.kill, which sets killed.
        const isStoppedByTimeLimit = child.killed;

        if (!isStoppedByTimeLimit) {
          return;
        }

        child.stdout.destroy();
        child.stderr.destroy();
        reject(
          new Error(
            `${command} ran longer than ${String(runSettings?.timeLimitMs)} ms and was stopped. ${stderr.trim()}`,
          ),
        );
      });

      child.once('close', function finish(code: number | null): void {
        // The exit listener above already rejected a command stopped by the time limit.
        const isStoppedByTimeLimit = child.killed;

        if (isStoppedByTimeLimit) {
          return;
        }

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

/**
 * The parent environment without LAUNCH_* variables, which hold launch's own secrets. A command
 * that needs one gets it through runSettings.environment.
 */
function listInheritedEnvironment(): Record<string, string> {
  const filteringInheritedVariables = Object.entries(process.env).filter(
    function isInheritedVariable(
      environmentVariable: [string, string | undefined],
    ): environmentVariable is [string, string] {
      const [variableName, variableSetting] = environmentVariable;

      return !variableName.startsWith('LAUNCH_') && variableSetting != null;
    },
  );

  return Object.fromEntries(filteringInheritedVariables);
}
