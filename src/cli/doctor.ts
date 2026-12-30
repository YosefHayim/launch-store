import { parseArgs } from 'node:util';

import { loadLaunchSettings } from '#src/settings/launch-settings';
import { runDoctor, type DoctorCheck } from '#src/preflight/doctor';
import { listManualBlockers } from '#src/preflight/manual-blockers';
import type { LaunchSettings } from '#src/settings/launch-settings';
import { type CliUi, printAgentReport } from '#src/cli/ui';

export interface DoctorCommandRequest {
  ui: CliUi;
  out?: (message: string) => void;
  isAgentReportRequested?: boolean;
  settings?: LaunchSettings;
  settingsPath?: string | undefined;
  checks?: (settings: LaunchSettings) => Promise<DoctorCheck[]>;
}

export function parseDoctorArguments(commandArguments: string[]) {
  const { values: flags } = parseArgs({
    args: commandArguments,
    options: {
      config: { type: 'string' },
      json: { type: 'boolean', default: false },
    },
  });

  return { settingsPath: flags.config, isAgentReportRequested: flags.json };
}

export async function runDoctorCommand(doctorCommand: DoctorCommandRequest): Promise<void> {
  const settings = doctorCommand.settings ?? (await loadLaunchSettings(doctorCommand.settingsPath));
  const runChecks = doctorCommand.checks ?? runDoctor;
  const isAgentReportRequested = doctorCommand.isAgentReportRequested == true;

  if (isAgentReportRequested) {
    const checks = await runChecks(settings);
    const out = doctorCommand.out ?? console.log;
    const hasNoFailedChecks = countFailedChecks(checks) == 0;

    printAgentReport(out, 'doctor', {
      ok: hasNoFailedChecks,
      checks,
      manualBlockers: listManualBlockers(settings, checks),
    });

    if (!hasNoFailedChecks) {
      process.exitCode = 1;
    }

    return;
  }

  const ui = doctorCommand.ui;

  ui.intro('launch doctor');

  const checks = await ui.waitFor('Checking tools, keys, and stores', function checkSetup() {
    return runChecks(settings);
  });

  printDoctorChecks(ui, checks);

  const failedCount = countFailedChecks(checks);

  if (failedCount == 0) {
    ui.outro('Ready to upload.');

    return;
  }

  ui.outro(`${String(failedCount)} check(s) need attention.`);
  process.exitCode = 1;
}

/** The passed checks together, then each warning and each failure on its own. */
export function printDoctorChecks(ui: CliUi, checks: readonly DoctorCheck[]): void {
  const passedChecks = checks.filter(function isPassed(check) {
    return check.status == 'ok';
  });

  if (passedChecks.length > 0) {
    const passedLines = passedChecks.map(function describePassedCheck(check) {
      return `✓ ${check.label}: ${check.detail}`;
    });

    ui.step(passedLines.join('\n'));
  }

  checks.forEach(function printProblem(check) {
    switch (check.status) {
      case 'ok':
        return;
      case 'warn':
        ui.warn(`${check.label}: ${check.detail}`);
        return;
      case 'fail':
        ui.error(`${check.label}: ${check.detail}`);
        return;
    }
  });
}

function countFailedChecks(checks: readonly DoctorCheck[]): number {
  const failedChecks = checks.filter(function isFailed(check) {
    return check.status == 'fail';
  });

  return failedChecks.length;
}
