import { ensureVersion } from '#src/apple/app-versions';
import type { LaunchSettings } from '#src/settings/launch-settings';
import type { StoreAccess } from '#src/store-sync/store-surface';
import { pickFields, isAllowedChoice, pickString } from '#src/unknown-fields';
import {
  findIncludedResource,
  pickRelationshipId,
  pickSingleResource,
  type AppleDocument,
  type AppleResource,
} from '#src/apple/documents';
import { isMissingResource, type AppleRequestClient } from '#src/apple/client';
import type { DemoAccount } from '#src/apple/submission-details/settings';

/** @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-appinfos-_id_ */
export const CATEGORY_SLOTS = [
  'primaryCategory',
  'primarySubcategoryOne',
  'primarySubcategoryTwo',
  'secondaryCategory',
  'secondarySubcategoryOne',
  'secondarySubcategoryTwo',
] as const;

/** @see https://developer.apple.com/documentation/appstoreconnectapi/appinfo/attributes-data.dictionary */
const EDITABLE_APP_INFO_STATES = [
  'PREPARE_FOR_SUBMISSION',
  'DEVELOPER_REJECTED',
  'REJECTED',
] as const;

export type CategorySlot = (typeof CATEGORY_SLOTS)[number];

export type CategoryIdsBySlot = { [slot in CategorySlot]: string | null };

export interface AppInfoSnapshot {
  id: string;
  isEditable: boolean;
  ageRatingDeclarationId: string | null;
  ageRatingAttributes: Record<string, unknown> | null;
  categoryIds: CategoryIdsBySlot;
}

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

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-appinfos */
export async function getAppInfoSnapshot(
  client: AppleRequestClient,
  appId: string,
): Promise<AppInfoSnapshot> {
  const includedRelationships = ['ageRatingDeclaration', ...CATEGORY_SLOTS].join(',');
  const appInfosDocument = await client.request(
    'GET',
    `/apps/${appId}/appInfos?include=${includedRelationships}&limit=10`,
  );
  const appInfoFields = pickAppInfoFields(appInfosDocument);
  const appInfoId = pickString(appInfoFields, 'id');

  if (appInfoId == null) {
    throw new Error('App Store Connect returned an app info without an id.');
  }

  const ageRatingDeclarationId = pickRelationshipId(appInfoFields, 'ageRatingDeclaration');
  const ageRatingDeclaration = findIncludedResource(
    appInfosDocument,
    'ageRatingDeclarations',
    ageRatingDeclarationId,
  );

  return {
    id: appInfoId,
    isEditable: isAppInfoEditable(appInfoFields),
    ageRatingDeclarationId,
    ageRatingAttributes: pickFields(ageRatingDeclaration?.['attributes']),
    categoryIds: {
      primaryCategory: pickRelationshipId(appInfoFields, 'primaryCategory'),
      primarySubcategoryOne: pickRelationshipId(appInfoFields, 'primarySubcategoryOne'),
      primarySubcategoryTwo: pickRelationshipId(appInfoFields, 'primarySubcategoryTwo'),
      secondaryCategory: pickRelationshipId(appInfoFields, 'secondaryCategory'),
      secondarySubcategoryOne: pickRelationshipId(appInfoFields, 'secondarySubcategoryOne'),
      secondarySubcategoryTwo: pickRelationshipId(appInfoFields, 'secondarySubcategoryTwo'),
    },
  };
}

/** An app can have a live app info and an editable one; the editable one is the one to change. */
function pickAppInfoFields(appInfosDocument: AppleDocument): Record<string, unknown> {
  const appInfoList: unknown = appInfosDocument.data;

  if (!Array.isArray(appInfoList)) {
    throw new Error('App Store Connect returned no app info list.');
  }

  const appInfoFieldsList = appInfoList.flatMap(function pickAppInfo(candidate: unknown) {
    const appInfoFields = pickFields(candidate);

    if (appInfoFields != null) {
      return [appInfoFields];
    }

    return [];
  });
  const editableAppInfoFields = appInfoFieldsList.find(isAppInfoEditable);

  if (editableAppInfoFields != null) {
    return editableAppInfoFields;
  }

  const liveAppInfoFields = appInfoFieldsList[0];

  if (liveAppInfoFields == null) {
    throw new Error('App Store Connect returned no app info for this app.');
  }

  return liveAppInfoFields;
}

function isAppInfoEditable(appInfoFields: Record<string, unknown>): boolean {
  const appInfoAttributes = pickFields(appInfoFields['attributes']);

  return isAllowedChoice(appInfoAttributes?.['state'], EDITABLE_APP_INFO_STATES);
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-appstoreversions-_id_-appstorereviewdetail */
export async function findReviewDetail(
  client: AppleRequestClient,
  editableVersion: AppleResource | null,
): Promise<AppleResource | null> {
  if (editableVersion == null) {
    return null;
  }

  try {
    const reviewDetailDocument = await client.request(
      'GET',
      `/appStoreVersions/${editableVersion.id}/appStoreReviewDetail`,
    );

    return pickSingleResource(reviewDetailDocument);
  } catch (error) {
    if (isMissingResource(error)) {
      return null;
    }

    throw error;
  }
}

interface GetVersionIdToEditOptions {
  client: AppleRequestClient;
  appId: string;
  editableVersion: AppleResource | null;
  settings: LaunchSettings;
}

export async function getVersionIdToEdit({
  client,
  appId,
  editableVersion,
  settings,
}: GetVersionIdToEditOptions): Promise<string> {
  if (editableVersion != null) {
    return editableVersion.id;
  }

  const iosApp = settings.ios;

  if (iosApp == null) {
    throw new Error('launch.config.ts has no ios app.');
  }

  return ensureVersion({
    client,
    appId,
    versionString: iosApp.version,
    buildId: undefined,
    releaseType: iosApp.releaseType ?? 'afterApproval',
  });
}
