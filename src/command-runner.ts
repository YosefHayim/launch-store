// All external tools go through one runner so the release flow is testable.

import { spawn } from 'node:child_process';

export interface CommandRunSettings {
  cwd?: string;
  environment?: Record<string, string>;
  /** Written to the command's stdin, which is then closed. Use it for secrets, never arguments. */
  stdin?: string;
  /** Stops the command with SIGTERM once it runs longer than this. */
  timeLimitMs?: number;
  /** True for a command that prints a secret, so its normal output never gets into an error. */
  printsSecret?: boolean;
}

// The end of the output is where Xcode and Gradle say what went wrong.
const SHOWN_LINE_LIMIT = 40;
const SHOWN_CHARACTER_LIMIT = 4096;

const SECRET_NAME_PARTS = ['TOKEN', 'SECRET', 'PASSWORD', 'PASSPHRASE', 'KEY'];
const SHORTEST_SHELL_SECRET = 8;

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

function createCommandError(command: string, code: number | null, failedOutput: string): Error {
  return Object.assign(new Error(`${command} exited ${String(code)}. ${failedOutput}`), {
    exitCode: code,
  });
}

/**
 * The last lines a failed command printed, then its error output. The passwords the command got
 * are hidden, and normal output is left out when it could hold another secret.
 */
function describeFailedOutput(
  commandStreams: CommandStreams,
  runSettings: CommandRunSettings = {},
): string {
  const handedOverPasswords = Object.values(runSettings.environment ?? {});
  const knownPasswords = [...handedOverPasswords, ...listShellSecrets()];
  const errorOutput = hidePasswords(commandStreams.stderr.trim(), knownPasswords);
  const gotSecretOnStdin = runSettings.stdin != null && runSettings.stdin.length > 0;

  if (gotSecretOnStdin || runSettings.printsSecret == true) {
    return errorOutput;
  }

  const normalOutput = hidePasswords(commandStreams.stdout.trim(), knownPasswords);
  const lastLines = normalOutput.split('\n').slice(-SHOWN_LINE_LIMIT).join('\n');
  const shownOutput = lastLines.slice(-SHOWN_CHARACTER_LIMIT);

  return `${shownOutput}\n${errorOutput}`.trim();
}

/** The shell variables a build tool may print, such as a CI token, that are secret by their name. */
function listShellSecrets(): string[] {
  const shellSecrets: string[] = [];

  for (const [variableName, variableSetting] of Object.entries(listInheritedEnvironment())) {
    const hasSecretName = SECRET_NAME_PARTS.some(function isInVariableName(namePart) {
      return variableName.toUpperCase().includes(namePart);
    });

    // A short setting such as "1" is no secret, and hiding it would hide half of the output.
    if (hasSecretName && variableSetting.length >= SHORTEST_SHELL_SECRET) {
      shellSecrets.push(variableSetting);
    }
  }

  return shellSecrets;
}

function hidePasswords(commandOutput: string, passwords: readonly string[]): string {
  let safeOutput = commandOutput;

  for (const password of passwords) {
    // An empty password would match between every two characters.
    if (password.length > 0) {
      safeOutput = safeOutput.replaceAll(password, '[hidden]');
    }
  }

  return safeOutput;
}

export function pickCommandExitCode(error: unknown): number | null {
  const hasExitCodeField = error instanceof Error && 'exitCode' in error;

  if (!hasExitCodeField) {
    return null;
  }

  const exitCode = error.exitCode;

  if (typeof exitCode != 'number') {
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
        if (!child.killed) {
          return;
        }

        child.stdout.destroy();
        child.stderr.destroy();

        const failedOutput = describeFailedOutput({ stdout, stderr }, runSettings);

        reject(
          new Error(
            `${command} ran longer than ${String(runSettings?.timeLimitMs)} ms and was stopped. ${failedOutput}`,
          ),
        );
      });

      child.once('close', function finish(code: number | null): void {
        // The exit listener above already rejected a command stopped by the time limit.
        if (child.killed) {
          return;
        }

        if (code != 0) {
          const failedOutput = describeFailedOutput({ stdout, stderr }, runSettings);

          reject(createCommandError(command, code, failedOutput));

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
  const inheritedVariables = Object.entries(process.env).filter(function isInheritedVariable(
    environmentVariable: [string, string | undefined],
  ): environmentVariable is [string, string] {
    const [variableName, variableSetting] = environmentVariable;

    return !variableName.startsWith('LAUNCH_') && variableSetting != null;
  });

  return Object.fromEntries(inheritedVariables);
}
