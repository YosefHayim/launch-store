// Manual store steps that the public APIs cannot perform.

import type { DoctorCheck } from './apple/doctor.ts';
import type { LaunchConfig } from './types.ts';

export interface ManualBlocker {
  code: string;
  store: 'apple' | 'google';
  label: string;
  detail: string;
  url: string;
}

const RESOLVED_BY_CHECK: Record<string, string> = {
  ASC_API_KEY: 'apple.key',
  APP_RECORD: 'apple.app',
  PLAY_SERVICE_ACCOUNT: 'google.serviceAccount',
};

export function manualBlockersFor(
  config: LaunchConfig,
  checks: readonly DoctorCheck[] = [],
): ManualBlocker[] {
  const resolved = new Set(
    checks
      .filter(function isResolved(check) {
        return check.status == 'ok';
      })
      .map(function readCode(check) {
        return check.code;
      }),
  );

  return catalogFor(config).filter(function isUnresolved(blocker) {
    const checkCode = RESOLVED_BY_CHECK[blocker.code];

    return checkCode == null || !resolved.has(checkCode);
  });
}

function catalogFor(config: LaunchConfig): ManualBlocker[] {
  const blockers: ManualBlocker[] = [];

  if (config.ios != null) {
    blockers.push(
      {
        code: 'ASC_API_KEY',
        store: 'apple',
        label: 'Create an App Store Connect API key',
        detail:
          'Create an App Manager API key in Users and Access → Integrations, then save its key ID, issuer ID, and .p8 with launch init.',
        url: 'https://appstoreconnect.apple.com/access/integrations/api',
      },
      {
        code: 'APP_RECORD',
        store: 'apple',
        label: 'Create the App Store app record',
        detail: 'There is no POST /v1/apps; create the app once and connect its bundle ID.',
        url: 'https://appstoreconnect.apple.com/apps',
      },
      {
        code: 'AGREEMENTS_TAX_BANKING',
        store: 'apple',
        label: 'Accept agreements, tax, and banking',
        detail: 'App Store Connect requires these before a version can be submitted.',
        url: 'https://appstoreconnect.apple.com/agreements',
      },
      {
        code: 'APP_PRIVACY',
        store: 'apple',
        label: 'Complete App Privacy details',
        detail: 'The nutrition label cannot be set through the App Store Connect API.',
        url: 'https://appstoreconnect.apple.com/apps',
      },
      {
        code: 'EXPORT_COMPLIANCE',
        store: 'apple',
        label: 'Answer export compliance',
        detail: 'Document the export declaration in App Store Connect for this app.',
        url: 'https://appstoreconnect.apple.com/apps',
      },
    );
  }

  if (config.android != null) {
    blockers.push(
      {
        code: 'PLAY_APP_RECORD',
        store: 'google',
        label: 'Create the Play app and enroll in App Signing',
        detail: 'The service account cannot create the Play app record or opt into App Signing.',
        url: 'https://play.google.com/console',
      },
      {
        code: 'PLAY_SERVICE_ACCOUNT',
        store: 'google',
        label: 'Grant Play Android Publisher access',
        detail:
          'Create a service account, grant it Android Publisher access, and store its JSON with launch init.',
        url: 'https://cloud.google.com/iam/docs/service-account-overview',
      },
      {
        code: 'PLAY_PAYMENTS_PROFILE',
        store: 'google',
        label: 'Create a payments profile for paid apps',
        detail: 'Paid apps need a Play payments profile before catalog APIs can publish products.',
        url: 'https://support.google.com/googleplay/android-developer/answer/6334375',
      },
    );
  }

  return blockers;
}
