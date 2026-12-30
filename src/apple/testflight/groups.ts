// The TestFlight groups of an app, which get testers and builds.

import { type AppleRequestClient, listAllAppleResources } from '#src/apple/connection/client';
import { pickAttribute } from '#src/apple/connection/documents';

/** The beta group list allows at most 200 per page. */
const GROUPS_PAGE_SIZE = 200;

/**
 * Each group name with its id.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-betagroups
 */
export async function listBetaGroupIds(
  client: AppleRequestClient,
  appId: string,
): Promise<Map<string, string>> {
  const betaGroups = await listAllAppleResources(
    client,
    `/apps/${appId}/betaGroups?limit=${GROUPS_PAGE_SIZE}&fields[betaGroups]=name`,
  );
  const groupIdsByName = new Map<string, string>();

  for (const betaGroup of betaGroups) {
    const groupName = pickAttribute(betaGroup, 'name');

    if (groupName != null) {
      groupIdsByName.set(groupName, betaGroup.id);
    }
  }

  return groupIdsByName;
}
