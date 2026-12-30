// Manual store steps that the public APIs cannot perform.

import type { DoctorCheck } from '#src/preflight/doctor';
import type { LaunchSettings } from '#src/settings/launch-settings';

export interface ManualBlocker {
  code: string;
  store: 'apple' | 'google';
  label: string;
  detail: string;
  url: string;
  /** Official documentation behind this blocker; `url` is where the user goes to resolve it. */
  source: string;
  /**
   * What launch sync leaves out while it sends the rest of the plan. item: only what this
   * blocker describes, which is not among the changes of the plan. area: every change of the
   * surface. When absent, launch sync sends nothing until the blocker is resolved.
   */
  leavesOut?: 'item' | 'area';
}

const RESOLVED_BY_CHECK: Record<string, string> = {
  ASC_API_KEY: 'apple.key',
  APP_RECORD: 'apple.app',
  PLAY_SERVICE_ACCOUNT: 'google.serviceAccount',
  APP_PRIVACY: 'apple.privacy',
  EXPORT_COMPLIANCE: 'apple.exportCompliance',
  PLAY_APP_RECORD: 'google.firstUpload',
};

export const PLAY_ROLLOUT_SCHEDULE: ManualBlocker = {
  code: 'PLAY_ROLLOUT_SCHEDULE',
  store: 'google',
  label: 'Schedule the Play rollout in Play Console',
  detail: 'The Play API changes live track state; it has no endpoint to schedule a future rollout.',
  url: 'https://play.google.com/console',
  source: 'https://developers.google.com/android-publisher/api-ref/rest/v3/edits.tracks/update',
};

export function listManualBlockers(
  settings: LaunchSettings,
  checks: readonly DoctorCheck[] = [],
): ManualBlocker[] {
  const passingCheckCodes = new Set(
    checks
      .filter(function isResolved(check) {
        return check.status == 'ok';
      })
      .map(function pickCheckCode(check) {
        return check.code;
      }),
  );

  return listBlockersForSettings(settings).filter(function isUnresolved(blocker) {
    const checkCode = RESOLVED_BY_CHECK[blocker.code];

    const isResolvedByPassingCheck = checkCode != null && passingCheckCodes.has(checkCode);

    return !isResolvedByPassingCheck;
  });
}

function listBlockersForSettings(settings: LaunchSettings): ManualBlocker[] {
  const blockers: ManualBlocker[] = [];

  if (settings.ios != null) {
    blockers.push(
      {
        code: 'ASC_API_KEY',
        store: 'apple',
        label: 'Create an App Store Connect API key',
        detail:
          'Create an App Manager API key in Users and Access → Integrations, then save its key ID, issuer ID, and .p8 with launch init.',
        url: 'https://appstoreconnect.apple.com/access/integrations/api',
        source:
          'https://developer.apple.com/documentation/appstoreconnectapi/creating-api-keys-for-app-store-connect-api',
      },
      {
        code: 'APP_RECORD',
        store: 'apple',
        label: 'Create the App Store app record',
        detail: 'There is no POST /v1/apps; create the app once and connect its bundle ID.',
        url: 'https://appstoreconnect.apple.com/apps',
        source:
          'https://developer.apple.com/help/app-store-connect/create-an-app-record/add-a-new-app',
      },
      {
        code: 'AGREEMENTS_TAX_BANKING',
        store: 'apple',
        label: 'Accept agreements, tax, and banking',
        detail: 'App Store Connect requires these before a version can be submitted.',
        url: 'https://appstoreconnect.apple.com/agreements',
        source:
          'https://developer.apple.com/help/app-store-connect/manage-agreements/sign-and-update-agreements',
      },
      {
        code: 'APP_PRIVACY',
        store: 'apple',
        label: 'Complete App Privacy details',
        detail: 'The nutrition label cannot be set through the App Store Connect API.',
        url: 'https://appstoreconnect.apple.com/apps',
        source:
          'https://developer.apple.com/help/app-store-connect/manage-app-information/manage-app-privacy',
      },
      {
        code: 'EXPORT_COMPLIANCE',
        store: 'apple',
        label: 'Answer export compliance',
        detail: 'Document the export declaration in App Store Connect for this app.',
        url: 'https://appstoreconnect.apple.com/apps',
        source:
          'https://developer.apple.com/help/app-store-connect/manage-app-information/overview-of-export-compliance',
      },
    );
  }

  if (settings.android != null) {
    blockers.push(
      {
        code: 'PLAY_APP_RECORD',
        store: 'google',
        label: 'Create the Play app and enroll in App Signing',
        detail: 'The service account cannot create the Play app record or opt into App Signing.',
        url: 'https://play.google.com/console',
        source: 'https://support.google.com/googleplay/android-developer/answer/9859152',
      },
      {
        code: 'PLAY_SERVICE_ACCOUNT',
        store: 'google',
        label: 'Grant Play Android Publisher access',
        detail:
          'Create a service account, grant it Android Publisher access, and store its JSON with launch init.',
        url: 'https://play.google.com/console/users-and-permissions',
        source: 'https://developers.google.com/android-publisher/getting_started',
      },
      {
        code: 'PLAY_PAYMENTS_PROFILE',
        store: 'google',
        label: 'Create a payments profile for paid apps',
        detail: 'Paid apps need a Play payments profile before catalog APIs can publish products.',
        url: 'https://play.google.com/console',
        source: 'https://support.google.com/googleplay/android-developer/answer/7161426',
      },
    );
  }

  return blockers;
}
