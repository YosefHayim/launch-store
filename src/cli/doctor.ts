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

export async function runDoctorCommand(request: DoctorCommandRequest): Promise<void> {
  const settings = request.settings ?? (await loadLaunchSettings(request.settingsPath));
  const runChecks = request.checks ?? runDoctor;
  const isAgentReportRequested = request.isAgentReportRequested == true;

  if (isAgentReportRequested) {
    const checks = await runChecks(settings);
    const out = request.out ?? console.log;

    printAgentReport(out, 'doctor', {
      ok: countFailedChecks(checks) == 0,
      checks,
      manualBlockers: listManualBlockers(settings, checks),
    });

    return;
  }

  const ui = request.ui;

  ui.intro('launch doctor');

  const checks = await ui.waitFor('Checking tools, keys, and stores', function checkSetup() {
    return runChecks(settings);
  });
  const filteringPassedChecks = checks.filter(function isPassed(check) {
    return check.status == 'ok';
  });
  const hasPassedChecks = filteringPassedChecks.length > 0;

  if (hasPassedChecks) {
    const passedLines = filteringPassedChecks.map(function describePassedCheck(check) {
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

  const failedCount = countFailedChecks(checks);
  const hasNoFailures = failedCount == 0;

  if (hasNoFailures) {
    ui.outro('Ready to upload.');

    return;
  }

  ui.outro(`${String(failedCount)} check(s) need attention.`);
}

function countFailedChecks(checks: readonly DoctorCheck[]): number {
  const filteringFailedChecks = checks.filter(function isFailed(check) {
    return check.status == 'fail';
  });

  return filteringFailedChecks.length;
}
