import { loadConfig } from '../config.ts';
import { runDoctor, type DoctorCheck } from '../apple/doctor.ts';
import type { CliUi } from './ui.ts';

export interface DoctorCommandOptions {
  ui: CliUi;
  configPath?: string;
  checks?: (config: Awaited<ReturnType<typeof loadConfig>>) => Promise<DoctorCheck[]>;
}

export async function runDoctorCommand(options: DoctorCommandOptions): Promise<void> {
  const config = await loadConfig(options.configPath);
  const checks = await (options.checks ?? runDoctor)(config);
  options.ui.intro('launch doctor');

  checks.forEach(function print(check) {
    const prefix = check.status === 'ok' ? '✓' : check.status === 'warn' ? '!' : '✗';
    const message = `${prefix} ${check.label}: ${check.detail}`;

    if (check.status === 'ok') {
      options.ui.info(message);
      return;
    }

    if (check.status === 'warn') {
      options.ui.warn(message);
      return;
    }

    options.ui.error(message);
  });

  const failures = checks.filter(function isFailure(check) {
    return check.status === 'fail';
  });
  options.ui.outro(
    failures.length === 0
      ? 'Ready to ship.'
      : `${String(failures.length)} check(s) need attention.`,
  );
}
