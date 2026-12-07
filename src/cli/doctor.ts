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

export async function runDoctorCommand(request: DoctorCommandRequest): Promise<void> {
  const settings = request.settings ?? (await loadLaunchSettings(request.settingsPath));
  const runChecks = request.checks ?? runDoctor;
  const checks = await runChecks(settings);
  const failures = checks.filter(function isFailure(check) {
    return check.status == 'fail';
  });
  const hasNoFailures = failures.length == 0;
  const isAgentReportRequested = request.isAgentReportRequested == true;

  if (isAgentReportRequested) {
    const out = request.out ?? console.log;

    printAgentReport(out, 'doctor', {
      ok: hasNoFailures,
      checks,
      manualBlockers: listManualBlockers(settings, checks),
    });

    return;
  }

  request.ui.intro('launch doctor');

  checks.forEach(function printCheck(check) {
    switch (check.status) {
      case 'ok':
        request.ui.step(`✓ ${check.label}: ${check.detail}`);
        return;
      case 'warn':
        request.ui.warn(`! ${check.label}: ${check.detail}`);
        return;
      case 'fail':
        request.ui.error(`✗ ${check.label}: ${check.detail}`);
        return;
    }
  });

  if (hasNoFailures) {
    request.ui.outro('Ready to upload.');

    return;
  }

  request.ui.outro(`${String(failures.length)} check(s) need attention.`);
}
