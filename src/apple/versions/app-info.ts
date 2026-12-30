// The app info of an app: its age rating and categories, and whether it can still change.

import type { AppleRequestClient } from '#src/apple/connection/client';
import {
  type AppleDocument,
  findIncludedResource,
  pickRelationshipId,
} from '#src/apple/connection/documents';
import { isAllowedChoice, pickFields, pickString } from '#src/unknown-fields';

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

type CategorySlot = (typeof CATEGORY_SLOTS)[number];

export type CategoryIdsBySlot = { [slot in CategorySlot]: string | null };

export interface AppInfoSnapshot {
  id: string;
  isEditable: boolean;
  ageRatingDeclarationId: string | null;
  ageRatingAttributes: Record<string, unknown> | null;
  categoryIds: CategoryIdsBySlot;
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

export function requireEditableAppInfo(appInfo: AppInfoSnapshot): void {
  if (!appInfo.isEditable) {
    throw new Error(
      'App Store Connect has no editable app info. Create a new version, then run launch sync again.',
    );
  }
}
