import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { createAppleReply, createTestAppleCredentials } from '#src/apple/connection/apple-api.fake';
import { AppleClient } from '#src/apple/connection/client';
import { createFakeStoreAccess } from '#src/store-sync/store-access.fake';
import { parseDocument, requireFields } from '#src/unknown-fields';
import { runTeamCommand } from '#src/cli/team';
import { createQuietUi } from '#src/cli/ui.fake';

const SECOND_USERS_PAGE = 'https://api.appstoreconnect.apple.com/v1/users?cursor=page-2&limit=200';

describe('runTeamCommand', function describeTeamCommand() {
  let appleFetch: ReturnType<typeof mock.fn<typeof fetch>>;
  let client: AppleClient;
  let agentMessages: string[];

  beforeEach(function createAppleClient() {
    agentMessages = [];
    appleFetch = mock.fn<typeof fetch>(
      async function replyLikeAppStoreConnect(requestTarget, init) {
        const url = new URL(String(requestTarget));
        const route = `${init?.method ?? 'GET'} ${url.pathname}`;
        const isSecondUsersPage = url.searchParams.get('cursor') == 'page-2';

        switch (route) {
          case 'GET /v1/users':
            if (isSecondUsersPage) {
              return createAppleReply({
                data: [
                  {
                    type: 'users',
                    id: 'user-2',
                    attributes: {
                      username: 'dev@demo.app',
                      firstName: 'Sam',
                      roles: ['DEVELOPER'],
                    },
                  },
                ],
                links: { self: SECOND_USERS_PAGE },
              });
            }

            return createAppleReply({
              data: [
                {
                  type: 'users',
                  id: 'user-1',
                  attributes: {
                    username: 'owner@demo.app',
                    firstName: 'Dana',
                    lastName: 'Levi',
                    roles: ['ADMIN', 'ACCOUNT_HOLDER'],
                    allAppsVisible: true,
                    provisioningAllowed: false,
                  },
                },
              ],
              links: { self: '/v1/users', next: SECOND_USERS_PAGE },
            });
          case 'GET /v2/sandboxTesters':
            return createAppleReply({
              data: [
                {
                  type: 'sandboxTesters',
                  id: 'sandbox-1',
                  attributes: {
                    firstName: 'Test',
                    lastName: 'Buyer',
                    acAccountName: 'buyer@demo.app',
                    territory: 'USA',
                  },
                },
              ],
            });
          default:
            return createAppleReply({ errors: [{ detail: `Unexpected ${route}` }] }, 404);
        }
      },
    );
    client = new AppleClient(createTestAppleCredentials(), {
      fetchImpl: appleFetch,
      maxRetries: 0,
    });
  });

  afterEach(function resetMocks() {
    mock.reset();
  });

  function collectAgentMessage(message: string): void {
    agentMessages.push(message);
  }

  function pickAgentReport(): Record<string, unknown> {
    return requireFields(parseDocument(agentMessages[0] ?? '', 'team json'), 'team json');
  }

  it('lists team members from every page with their roles', async function listsTeamMembers() {
    await runTeamCommand({
      ui: createQuietUi(false),
      out: collectAgentMessage,
      teamTask: { action: 'users' },
      isAgentReportRequested: true,
      storeAccess: createFakeStoreAccess({ appleClient: client }),
    });

    assert.deepEqual(pickAgentReport(), {
      schemaVersion: 1,
      command: 'team',
      teamMembers: [
        {
          id: 'user-1',
          username: 'owner@demo.app',
          firstName: 'Dana',
          lastName: 'Levi',
          access: {
            roles: ['ADMIN', 'ACCOUNT_HOLDER'],
            allAppsVisible: true,
            provisioningAllowed: false,
          },
        },
        {
          id: 'user-2',
          username: 'dev@demo.app',
          firstName: 'Sam',
          lastName: null,
          access: { roles: ['DEVELOPER'], allAppsVisible: null, provisioningAllowed: null },
        },
      ],
    });
  });

  it('lists sandbox testers from the version 2 API', async function listsSandboxTesters() {
    await runTeamCommand({
      ui: createQuietUi(false),
      out: collectAgentMessage,
      teamTask: { action: 'sandbox-testers' },
      isAgentReportRequested: true,
      storeAccess: createFakeStoreAccess({ appleClient: client }),
    });

    assert.deepEqual(pickAgentReport(), {
      schemaVersion: 1,
      command: 'team',
      sandboxTesters: [
        {
          id: 'sandbox-1',
          accountName: 'buyer@demo.app',
          firstName: 'Test',
          lastName: 'Buyer',
          territory: 'USA',
        },
      ],
    });
  });
});
