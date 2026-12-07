import { loadConfig } from '../launch-settings.ts';
import { runDoctor, type DoctorCheck } from '../doctor.ts';
import { manualBlockersFor } from '../manual-blockers.ts';
import type { LaunchConfig } from '../launch-settings.ts';
import { type CliUi, printAgentReport } from './ui.ts';

export interface DoctorCommandOptions {
  ui: CliUi;
  out?: (message: string) => void;
  json?: boolean;
  config?: LaunchConfig;
  configPath?: string | undefined;
  checks?: (config: LaunchConfig) => Promise<DoctorCheck[]>;
}

export async function runDoctorCommand(options: DoctorCommandOptions): Promise<void> {
  const config = options.config ?? (await loadConfig(options.configPath));
  const runChecks = options.checks ?? runDoctor;
  const checks = await runChecks(config);
  const failures = checks.filter(function isFailure(check) {
    return check.status == 'fail';
  });
  const hasNoFailures = failures.length == 0;
  const isAgentReportRequested = options.json == true;

  if (isAgentReportRequested) {
    const out = options.out ?? console.log;

    printAgentReport(out, 'doctor', {
      ok: hasNoFailures,
      checks,
      manualBlockers: manualBlockersFor(config, checks),
    });

    return;
  }

  options.ui.intro('launch doctor');

  checks.forEach(function printCheck(check) {
    switch (check.status) {
      case 'ok':
        options.ui.info(`✓ ${check.label}: ${check.detail}`);
        return;
      case 'warn':
        options.ui.warn(`! ${check.label}: ${check.detail}`);
        return;
      case 'fail':
        options.ui.error(`✗ ${check.label}: ${check.detail}`);
        return;
    }
  });

  if (hasNoFailures) {
    options.ui.outro('Ready to ship.');

    return;
  }

  options.ui.outro(`${String(failures.length)} check(s) need attention.`);
}
