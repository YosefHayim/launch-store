// launch adopt reads what the stores hold now and folds it into launch.config.ts,
// so an app first set up in the store consoles can move to launch sync.

import { appleEuDistributionSurface } from '#src/apple/eu-distribution';
import { appleWalletIdsSurface } from '#src/apple/wallet-ids';
import {
  parseLaunchSettings,
  type IosAppSettings,
  type LaunchSettings,
} from '#src/settings/launch-settings';
import {
  mergeCapturedSettings,
  mergeSavedPlatform,
  type SnapshotStores,
} from '#src/store-sync/store-snapshots';
import type { CapturedStoreSettings, StoreSurface } from '#src/store-sync/store-surface';

/** Surfaces that read back only the IDs launch.config.ts declares, with the field that declares them. */
const DECLARED_ID_FIELDS = new Map<StoreSurface, keyof IosAppSettings>([
  [appleWalletIdsSurface, 'walletIds'],
  [appleEuDistributionSurface, 'euDistribution'],
]);

/** The settings file after adoption, and the top-level fields the stores changed, such as ios.listing. */
export interface StoreAdoption {
  adoptedSettings: LaunchSettings;
  changedFields: string[];
}

/**
 * Read-only: captures every surface that can read its live settings and lets the
 * live fields win over launch.config.ts. The caller confirms and writes the file.
 */
export async function planStoreAdoption(
  settings: LaunchSettings,
  snapshotStores: SnapshotStores,
): Promise<StoreAdoption> {
  const filteringCapturableSurfaces = snapshotStores.surfaces.filter(
    function isCapturableSurface(surface) {
      return canCaptureLiveSettings(settings, surface);
    },
  );
  const capturedParts = await Promise.all(
    filteringCapturableSurfaces.map(function captureSurface(surface) {
      return surface.captureLiveSettings?.(settings, snapshotStores.storeAccess) ?? null;
    }),
  );
  let capturedSettings: CapturedStoreSettings = {};

  for (const capturedPart of capturedParts) {
    const hasCapturedPart = capturedPart != null;

    if (hasCapturedPart) {
      capturedSettings = mergeCapturedSettings(capturedSettings, capturedPart);
    }
  }

  const adoptedSettings = parseLaunchSettings({
    ...settings,
    ios: mergeSavedPlatform(settings.ios, capturedSettings.ios),
    android: mergeSavedPlatform(settings.android, capturedSettings.android),
  });
  const changedFields = [
    ...listChangedFields('ios', settings.ios, adoptedSettings.ios),
    ...listChangedFields('android', settings.android, adoptedSettings.android),
  ];

  return { adoptedSettings, changedFields };
}

/** A surface can capture when it reads live settings and its app, and any IDs it needs, are declared. */
function canCaptureLiveSettings(settings: LaunchSettings, surface: StoreSurface): boolean {
  const hasNoCapture = surface.captureLiveSettings == null;

  if (hasNoCapture) {
    return false;
  }

  const isGoogleSurface = surface.store == 'google';

  if (isGoogleSurface) {
    return settings.android != null;
  }

  const iosApp = settings.ios;
  const hasNoIosApp = iosApp == null;

  if (hasNoIosApp) {
    return false;
  }

  const declaredIdField = DECLARED_ID_FIELDS.get(surface);
  const needsNoDeclaredIds = declaredIdField == null;

  if (needsNoDeclaredIds) {
    return true;
  }

  return iosApp[declaredIdField] != null;
}

/** Both sides come from parseLaunchSettings, so equal settings print the same. */
function listChangedFields(
  platformName: 'ios' | 'android',
  currentPlatform: object | undefined,
  adoptedPlatform: object | undefined,
): string[] {
  // Adoption never adds a platform, so a missing side means nothing changed.
  const hasMissingPlatform = currentPlatform == null || adoptedPlatform == null;

  if (hasMissingPlatform) {
    return [];
  }

  const currentFields = new Map(Object.entries(currentPlatform));
  const changedFields: string[] = [];

  for (const [fieldName, adoptedField] of Object.entries(adoptedPlatform)) {
    const isChangedField =
      JSON.stringify(currentFields.get(fieldName)) != JSON.stringify(adoptedField);

    if (isChangedField) {
      changedFields.push(`${platformName}.${fieldName}`);
    }
  }

  return changedFields;
}
