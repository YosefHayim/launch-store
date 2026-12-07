// The people on the App Store Connect team with their roles, and the sandbox Apple Accounts
// that buy in-app purchases in test builds. Both lists are read only.

import {
  pickAttribute,
  pickNextPageUrl,
  pickResources,
  type AppleReleaseClient,
  type AppleResource,
} from '#src/apple/client';

/** The most users or sandbox testers Apple returns in one page. */
const ACCOUNTS_PAGE_SIZE = 200;

type TeamAccountsClient = Pick<AppleReleaseClient, 'request'>;

export interface TeamMember {
  id: string;
  username: string | null;
  firstName: string | null;
  lastName: string | null;
  access: TeamMemberAccess;
}

export interface TeamMemberAccess {
  /** Roles such as ADMIN, APP_MANAGER, or DEVELOPER; null when Apple sends none. */
  roles: string[] | null;
  allAppsVisible: boolean | null;
  provisioningAllowed: boolean | null;
}

export interface SandboxTester {
  id: string;
  accountName: string | null;
  firstName: string | null;
  lastName: string | null;
  /** The App Store country or region the tester buys from, such as USA. */
  territory: string | null;
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-users */
export async function listTeamMembers(client: TeamAccountsClient): Promise<TeamMember[]> {
  const users = await listAllPages(
    client,
    `/users?limit=${ACCOUNTS_PAGE_SIZE}&fields[users]=username,firstName,lastName,roles,allAppsVisible,provisioningAllowed`,
  );

  return users.map(function pickTeamMember(user) {
    return {
      id: user.id,
      username: pickAttribute(user, 'username'),
      firstName: pickAttribute(user, 'firstName'),
      lastName: pickAttribute(user, 'lastName'),
      access: {
        roles: pickRoles(user),
        allAppsVisible: pickFlag(user, 'allAppsVisible'),
        provisioningAllowed: pickFlag(user, 'provisioningAllowed'),
      },
    };
  });
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/get-v2-sandboxtesters */
export async function listSandboxTesters(client: TeamAccountsClient): Promise<SandboxTester[]> {
  // Sandbox testers live under version 2 of the API, so the first page is a full URL.
  const sandboxAccounts = await listAllPages(
    client,
    `https://api.appstoreconnect.apple.com/v2/sandboxTesters?limit=${ACCOUNTS_PAGE_SIZE}`,
  );

  return sandboxAccounts.map(function pickSandboxTester(sandboxAccount) {
    return {
      id: sandboxAccount.id,
      accountName: pickAttribute(sandboxAccount, 'acAccountName'),
      firstName: pickAttribute(sandboxAccount, 'firstName'),
      lastName: pickAttribute(sandboxAccount, 'lastName'),
      territory: pickAttribute(sandboxAccount, 'territory'),
    };
  });
}

async function listAllPages(
  client: TeamAccountsClient,
  firstPageUrl: string,
): Promise<AppleResource[]> {
  const accounts: AppleResource[] = [];
  let pageUrl: string | null = firstPageUrl;

  while (pageUrl != null) {
    // biome-ignore lint/performance/noAwaitInLoops: each page needs the next link from the one before.
    const pageDocument = await client.request('GET', pageUrl);

    accounts.push(...pickResources(pageDocument));
    pageUrl = pickNextPageUrl(pageDocument);
  }

  return accounts;
}

function pickRoles(user: AppleResource): string[] | null {
  const roles = user.attributes?.['roles'];
  const hasRoleList = Array.isArray(roles);

  if (!hasRoleList) {
    return null;
  }

  return roles.filter(function isRoleName(role: unknown): role is string {
    return typeof role == 'string';
  });
}

function pickFlag(user: AppleResource, name: string): boolean | null {
  const flag = user.attributes?.[name];
  const isFlag = typeof flag == 'boolean';

  if (!isFlag) {
    return null;
  }

  return flag;
}
