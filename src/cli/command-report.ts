// The one place that prints how a command ended: as text for a person, or as JSON with --json.

import { type CliUi, printAgentReport } from '#src/cli/ui';

/** How one command ended. A command returns it; runReportedCommand prints it. */
export interface CommandReport {
  /** What --json prints after schemaVersion and command. */
  agentFields: Record<string, unknown>;
  /** Plain lines without a frame, such as a table that another program can read. */
  plainLines?: string[];
  noteTitle: string | null;
  noteLines: string[];
  closingLine: string | null;
  /** Why the command stopped halfway. It is thrown after what was done is printed. */
  stoppedBy?: unknown;
}

interface ReportedCommand {
  ui: CliUi;
  out?: (message: string) => void;
  isAgentReportRequested?: boolean;
}

/**
 * Runs a command and prints its report once. With --json, everything the command shows on the
 * way stays silent, so the output is one JSON document; questions still reach the user.
 */
export async function runReportedCommand<Command extends ReportedCommand>(
  commandName: string,
  command: Command,
  runCommand: (command: Command) => Promise<CommandReport>,
): Promise<void> {
  const printLine = command.out ?? console.log;

  if (command.isAgentReportRequested == true) {
    const report = await runCommand({ ...command, ui: createQuestionsOnlyUi(command.ui) });

    printAgentReport(printLine, commandName, report.agentFields);
    throwStopReason(report);

    return;
  }

  const report = await runCommand(command);

  for (const plainLine of report.plainLines ?? []) {
    printLine(plainLine);
  }

  if (report.noteLines.length > 0) {
    command.ui.note(report.noteLines.join('\n'), report.noteTitle ?? undefined);
  }

  if (report.closingLine != null) {
    command.ui.outro(report.closingLine);
  }

  throwStopReason(report);
}

function throwStopReason(report: CommandReport): void {
  if (report.stoppedBy != null) {
    throw report.stoppedBy;
  }
}

/** The same terminal, but it shows only questions. */
function createQuestionsOnlyUi(ui: CliUi): CliUi {
  return {
    ...ui,
    intro() {},
    outro() {},
    step() {},
    warn() {},
    error() {},
    note() {},
    async waitFor(_message, load) {
      return load();
    },
  };
}
