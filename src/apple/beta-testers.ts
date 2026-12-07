// TestFlight testers that launch keeps in line with launch.config.ts: per external
// beta group name, the tester emails. Launch only adds groups and testers; it never
// removes a tester, so a tester someone added by hand stays.

import {
  pickAttribute,
  pickCreatedResource,
  pickResources,
  type AppleReleaseClient,
} from '#src/apple/client';
import type { LaunchSettings } from '#src/settings/launch-settings';
import type {
  StoreAccess,
  StoreChange,
  StoreSurface,
  SurfacePlan,
} from '#src/store-sync/store-surface';
import { requireStringLists } from '#src/unknown-fields';

const BETA_TESTERS_LABEL = 'ios.testers';

/** The beta group and beta tester list endpoints allow at most 200 per page. */
const BETA_PAGE_SIZE = 200;

/** Tester emails per TestFlight group name. */
export type AppleBetaTesters = Record<string, string[]>;

/** The testers one group still needs; groupId is null when the group does not exist yet. */
interface BetaGroupInvites {
  groupName: string;
  groupId: string | null;
  newEmails: string[];
}

export function parseAppleBetaTesters(candidate: unknown): AppleBetaTesters | null {
  const isMissing = candidate == null;

  if (isMissing) {
    return null;
  }

  return requireStringLists(candidate, BETA_TESTERS_LABEL);
}

export const appleTestersSurface: StoreSurface = {
  name: 'testers',
  store: 'apple',
  planChanges: planAppleBetaTesters,
};

async function planAppleBetaTesters(
  settings: LaunchSettings,
  storeAccess: StoreAccess,
): Promise<SurfacePlan | null> {
  const iosApp = settings.ios;
  const hasNoIosApp = iosApp == null;

  if (hasNoIosApp) {
    return null;
  }

  const betaTesters = iosApp.testers;
  const hasNoBetaTesters = betaTesters == null;

  if (hasNoBetaTesters) {
    return null;
  }

  const client = await storeAccess.getAppleClient();
  const appleApp = await client.findApp(iosApp.bundleId);
  const groupIdsByName = await listBetaGroupIds(client, appleApp.id);
  const groupInvites = await Promise.all(
    Object.entries(betaTesters).map(async function findGroupInvites([groupName, plannedEmails]) {
      const groupId = groupIdsByName.get(groupName) ?? null;
      const liveEmails = await listGroupEmails(client, groupId);
      const newEmails = listNewEmails(plannedEmails, liveEmails);

      return { groupName, groupId, newEmails };
    }),
  );
  const changes = groupInvites.flatMap(listGroupChanges);

  async function applyChanges(): Promise<void> {
    for (const groupInvite of groupInvites) {
      // biome-ignore lint/performance/noAwaitInLoops: one change at a time, so a failure stops at a known group.
      const groupId = await getGroupIdToEdit(client, appleApp.id, groupInvite);

      for (const email of groupInvite.newEmails) {
        // biome-ignore lint/performance/noAwaitInLoops: one tester at a time, so a failure stops at a known email.
        await addBetaTester(client, appleApp.id, groupId, email);
      }
    }
  }

  return {
    surface: appleTestersSurface.name,
    store: appleTestersSurface.store,
    changes,
    manualBlockers: [],
    applyChanges,
  };
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-betagroups */
export async function listBetaGroupIds(
  client: Pick<AppleReleaseClient, 'request'>,
  appId: string,
): Promise<Map<string, string>> {
  const groupsDocument = await client.request(
    'GET',
    `/apps/${appId}/betaGroups?limit=${BETA_PAGE_SIZE}&fields[betaGroups]=name`,
  );
  const groupIdsByName = new Map<string, string>();

  for (const betaGroup of pickResources(groupsDocument)) {
    const groupName = pickAttribute(betaGroup, 'name');
    const hasGroupName = groupName != null;

    if (hasGroupName) {
      groupIdsByName.set(groupName, betaGroup.id);
    }
  }

  return groupIdsByName;
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-betagroups-_id_-betatesters */
async function listGroupEmails(
  client: AppleReleaseClient,
  groupId: string | null,
): Promise<Set<string>> {
  const liveEmails = new Set<string>();
  const isNewGroup = groupId == null;

  if (isNewGroup) {
    return liveEmails;
  }

  const testersDocument = await client.request(
    'GET',
    `/betaGroups/${groupId}/betaTesters?limit=${BETA_PAGE_SIZE}&fields[betaTesters]=email`,
  );

  for (const betaTester of pickResources(testersDocument)) {
    const email = pickAttribute(betaTester, 'email');
    const hasEmail = email != null;

    if (hasEmail) {
      liveEmails.add(email.toLowerCase());
    }
  }

  return liveEmails;
}

/** Apple matches tester emails without case, so launch compares them in lowercase. */
function listNewEmails(plannedEmails: string[], liveEmails: Set<string>): string[] {
  const seenEmails = new Set(liveEmails);
  const newEmails: string[] = [];

  for (const plannedEmail of plannedEmails) {
    const lowercaseEmail = plannedEmail.toLowerCase();
    const isSeen = seenEmails.has(lowercaseEmail);

    if (isSeen) {
      continue;
    }

    seenEmails.add(lowercaseEmail);
    newEmails.push(plannedEmail);
  }

  return newEmails;
}

function listGroupChanges(groupInvite: BetaGroupInvites): StoreChange[] {
  const groupChanges: StoreChange[] = [];
  const isNewGroup = groupInvite.groupId == null;

  if (isNewGroup) {
    groupChanges.push({ field: 'group', live: null, planned: groupInvite.groupName });
  }

  for (const email of groupInvite.newEmails) {
    groupChanges.push({ field: `${groupInvite.groupName}.${email}`, live: null, planned: email });
  }

  return groupChanges;
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-betagroups */
async function getGroupIdToEdit(
  client: AppleReleaseClient,
  appId: string,
  groupInvite: BetaGroupInvites,
): Promise<string> {
  const liveGroupId = groupInvite.groupId;
  const hasLiveGroup = liveGroupId != null;

  if (hasLiveGroup) {
    return liveGroupId;
  }

  const groupDocument = await client.request('POST', '/betaGroups', {
    data: {
      type: 'betaGroups',
      attributes: { name: groupInvite.groupName, isInternalGroup: false },
      relationships: { app: { data: { type: 'apps', id: appId } } },
    },
  });

  return pickCreatedResource(groupDocument).id;
}

/**
 * Links a tester the app already knows to the group, or creates the tester in it.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-betatesters
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-betagroups-_id_-relationships-betatesters
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-betatesters
 */
async function addBetaTester(
  client: AppleReleaseClient,
  appId: string,
  groupId: string,
  email: string,
): Promise<void> {
  const testersDocument = await client.request(
    'GET',
    `/betaTesters?filter[email]=${encodeURIComponent(email)}&filter[apps]=${appId}&limit=1`,
  );
  const knownTester = pickResources(testersDocument)[0];
  const hasKnownTester = knownTester != null;

  if (hasKnownTester) {
    await client.request('POST', `/betaGroups/${groupId}/relationships/betaTesters`, {
      data: [{ type: 'betaTesters', id: knownTester.id }],
    });

    return;
  }

  await client.request('POST', '/betaTesters', {
    data: {
      type: 'betaTesters',
      attributes: { email },
      relationships: { betaGroups: { data: [{ type: 'betaGroups', id: groupId }] } },
    },
  });
}
