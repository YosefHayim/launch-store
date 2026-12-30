import { type AppleRequestClient, findAppleResource } from '#src/apple/connection/client';
import type { AppleResource } from '#src/apple/connection/documents';
import type { DemoAccount } from '#src/apple/submission-details/settings';
import type { StoreAccess } from '#src/store-sync/store-surface';

export async function loadRequiredDemoAccountPassword(
  storeAccess: StoreAccess,
  bundleId: string,
  demoAccount: DemoAccount | undefined,
): Promise<string | null> {
  if (demoAccount?.required != true) {
    return null;
  }

  const demoAccountPassword = await storeAccess.loadDemoAccountPassword(bundleId);

  if (demoAccountPassword == null) {
    throw new Error(
      `No demo account password for ${bundleId}. Set LAUNCH_APPLE_DEMO_ACCOUNT_PASSWORD, or save it in the keychain as apple:demo-account-password:${bundleId}.`,
    );
  }

  return demoAccountPassword;
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-appstoreversions-_id_-appstorereviewdetail */
export async function findReviewDetail(
  client: AppleRequestClient,
  editableVersion: AppleResource | null,
): Promise<AppleResource | null> {
  if (editableVersion == null) {
    return null;
  }

  return findAppleResource(client, `/appStoreVersions/${editableVersion.id}/appStoreReviewDetail`);
}
