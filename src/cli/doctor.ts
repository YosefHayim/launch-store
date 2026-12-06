import { loadConfig } from '../launch-settings.ts';
import { runDoctor, type DoctorCheck } from '../doctor.ts';
import { manualBlockersFor } from '../manual-blockers.ts';
import type { LaunchConfig } from '../launch-settings.ts';
import { writeJsonEnvelope } from '../unknown-fields.ts';
import type { CliUi } from './ui.ts';

export interface DoctorCommandOptions {
  ui: CliUi;
  out?: (message: string) => void;
  json?: boolean;
  config?: LaunchConfig;
  configPath?: string;
  checks?: (config: LaunchConfig) => Promise<DoctorCheck[]>;
}

export async function runDoctorCommand(options: DoctorCommandOptions): Promise<void> {
  const config = options.config ?? (await loadConfig(options.configPath));
  const checks = await (options.checks ?? runDoctor)(config);
  const failures = checks.filter(function isFailure(check) {
    return check.status == 'fail';
  });

  if (options.json == true) {
    const out = options.out ?? console.log;

    writeJsonEnvelope(out, 'doctor', {
      ok: failures.length == 0,
      checks,
      manualBlockers: manualBlockersFor(config, checks),
    });

    return;
  }

  options.ui.intro('launch doctor');

  checks.forEach(function print(check) {
    const prefix = check.status == 'ok' ? '✓' : check.status == 'warn' ? '!' : '✗';
    const message = `${prefix} ${check.label}: ${check.detail}`;

    if (check.status == 'ok') {
      options.ui.info(message);
      return;
    }

    if (check.status == 'warn') {
      options.ui.warn(message);
      return;
    }

    options.ui.error(message);
  });

  options.ui.outro(
    failures.length == 0 ? 'Ready to ship.' : `${String(failures.length)} check(s) need attention.`,
  );
}
