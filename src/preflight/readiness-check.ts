import type { DoctorCheck } from '#src/preflight/doctor';
import { pickErrorMessage } from '#src/unknown-fields';

/** What one readiness check found: whether review can pass on this point, and why not. */
export interface ReadinessFinding {
  isReady: boolean;
  detail: string;
  /** Set when only a person in the store UI can close the gap. */
  manualStepUrl?: string;
}

export const LIST_LIMIT = 200;

export async function checkReadiness(
  code: string,
  label: string,
  findReadiness: () => Promise<ReadinessFinding>,
): Promise<DoctorCheck> {
  try {
    const finding = await findReadiness();

    if (finding.isReady) {
      return { code, label, status: 'ok', detail: finding.detail };
    }

    const manualStepUrl = finding.manualStepUrl;

    if (manualStepUrl != null) {
      return {
        code,
        label,
        status: 'warn',
        detail: finding.detail,
        manual: true,
        url: manualStepUrl,
      };
    }

    return { code, label, status: 'warn', detail: finding.detail };
  } catch (error) {
    return { code, label, status: 'warn', detail: pickErrorMessage(error) };
  }
}
