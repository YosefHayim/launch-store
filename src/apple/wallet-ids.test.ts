import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { createAppleReply, createTestAppleCredentials } from '#src/apple/connection/apple-api.fake';
import { AppleClient } from '#src/apple/connection/client';
import {
  appleWalletIdsSurface,
  parseAppleWalletIds,
  type AppleWalletIds,
} from '#src/apple/wallet-ids';
import type { IosAppSettings } from '#src/settings/ios-app';
import type { LaunchSettings } from '#src/settings/launch-settings';
import type { StoreAccess } from '#src/store-sync/store-surface';
import { createFakeStoreAccess } from '#src/store-sync/store-access.fake';
import { parseDocument } from '#src/unknown-fields';

interface SentAppleChange {
  route: string;
  sentDocument: unknown;
}

function createWalletIdsSettings(walletIds: AppleWalletIds | null): LaunchSettings {
  const iosApp: IosAppSettings = {
    name: 'Demo',
    bundleId: 'com.demo.app',
    version: '1.0.0',
    buildNumber: 1,
    scheme: 'Demo',
    projectPath: '.',
  };
  const hasWalletIds = walletIds != null;

  if (hasWalletIds) {
    iosApp.walletIds = walletIds;
  }

  return { name: 'Demo', projectPath: '.', ios: iosApp };
}

describe('Apple Wallet IDs', function describeAppleWalletIds() {
  let liveMerchantIds: unknown[];
  let livePassTypeIds: unknown[];
  let appleFetch: ReturnType<typeof mock.fn<typeof fetch>>;
  let storeAccess: StoreAccess;

  beforeEach(function createAppleStoreAccess() {
    liveMerchantIds = [];
    livePassTypeIds = [];
    appleFetch = mock.fn<typeof fetch>(
      async function replyLikeAppStoreConnect(requestTarget, init) {
        const url = new URL(String(requestTarget));
        const route = `${init?.method ?? 'GET'} ${url.pathname}`;

        switch (route) {
          case 'GET /v1/merchantIds':
            return createAppleReply({ data: liveMerchantIds });
          case 'GET /v1/passTypeIds':
            return createAppleReply({ data: livePassTypeIds });
          case 'POST /v1/merchantIds':
            return createAppleReply(
              { data: { type: 'merchantIds', id: 'merchant-new', attributes: {} } },
              201,
            );
          case 'PATCH /v1/passTypeIds/pass-live':
            return createAppleReply({
              data: { type: 'passTypeIds', id: 'pass-live', attributes: {} },
            });
          default:
            return createAppleReply({ errors: [{ detail: `Unexpected ${route}` }] }, 404);
        }
      },
    );
    storeAccess = createFakeStoreAccess({
      appleClient: new AppleClient(createTestAppleCredentials(), {
        fetchImpl: appleFetch,
        maxRetries: 0,
      }),
    });
  });

  afterEach(function resetMocks() {
    mock.reset();
  });

  function listSentChanges(): SentAppleChange[] {
    const sentChanges: SentAppleChange[] = [];

    for (const call of appleFetch.mock.calls) {
      const [requestTarget, init] = call.arguments;
      const method = init?.method ?? 'GET';
      const isRead = method == 'GET';

      if (isRead) {
        continue;
      }

      const url = new URL(String(requestTarget));
      let sentDocument: unknown = null;
      const serializedDocument = init?.body;
      const hasSerializedDocument = serializedDocument != null;

      if (hasSerializedDocument) {
        sentDocument = parseDocument(String(serializedDocument), 'sent document');
      }

      sentChanges.push({ route: `${method} ${url.pathname}`, sentDocument });
    }

    return sentChanges;
  }

  it('skips the surface when launch.config.ts has no Wallet IDs', async function skipUndeclaredWalletIds() {
    const surfacePlan = await appleWalletIdsSurface.planChanges(
      createWalletIdsSettings(null),
      storeAccess,
    );

    assert.equal(surfacePlan, null);
    assert.equal(appleFetch.mock.callCount(), 0);
  });

  it('creates a missing merchant ID, renames a changed pass type ID, and keeps a matching one', async function saveWalletIds() {
    livePassTypeIds = [
      {
        type: 'passTypeIds',
        id: 'pass-live',
        attributes: { identifier: 'pass.com.demo.app', name: 'Old Pass' },
      },
      {
        type: 'passTypeIds',
        id: 'pass-same',
        attributes: { identifier: 'pass.com.demo.ticket', name: 'Ticket' },
      },
      {
        type: 'passTypeIds',
        id: 'pass-other',
        attributes: { identifier: 'pass.com.demo.app.extra', name: 'Not configured' },
      },
    ];

    const surfacePlan = await appleWalletIdsSurface.planChanges(
      createWalletIdsSettings({
        merchantIds: { 'merchant.com.demo.app': 'Demo Pay' },
        passTypeIds: { 'pass.com.demo.app': 'Demo Pass', 'pass.com.demo.ticket': 'Ticket' },
      }),
      storeAccess,
    );

    assert.ok(surfacePlan != null);
    assert.deepEqual(surfacePlan.changes, [
      { field: 'merchantIds.merchant.com.demo.app', live: null, planned: 'Demo Pay' },
      { field: 'passTypeIds.pass.com.demo.app', live: 'Old Pass', planned: 'Demo Pass' },
    ]);

    const merchantIdsCall = appleFetch.mock.calls[0];
    assert.ok(merchantIdsCall != null);
    const merchantIdsUrl = new URL(String(merchantIdsCall.arguments[0]));
    assert.equal(merchantIdsUrl.searchParams.get('filter[identifier]'), 'merchant.com.demo.app');

    await surfacePlan.applyChanges();

    assert.deepEqual(listSentChanges(), [
      {
        route: 'POST /v1/merchantIds',
        sentDocument: {
          data: {
            type: 'merchantIds',
            attributes: { name: 'Demo Pay', identifier: 'merchant.com.demo.app' },
          },
        },
      },
      {
        route: 'PATCH /v1/passTypeIds/pass-live',
        sentDocument: {
          data: { type: 'passTypeIds', id: 'pass-live', attributes: { name: 'Demo Pass' } },
        },
      },
    ]);
  });

  it('captures the live description of each configured ID that exists', async function captureWalletIds() {
    liveMerchantIds = [
      {
        type: 'merchantIds',
        id: 'merchant-live',
        attributes: { identifier: 'merchant.com.demo.app', name: 'Live Pay' },
      },
    ];

    const capturedSettings = await appleWalletIdsSurface.captureLiveSettings?.(
      createWalletIdsSettings({
        merchantIds: { 'merchant.com.demo.app': 'Demo Pay', 'merchant.com.demo.new': 'New Pay' },
      }),
      storeAccess,
    );

    assert.deepEqual(capturedSettings, {
      ios: { walletIds: { merchantIds: { 'merchant.com.demo.app': 'Live Pay' } } },
    });
  });

  it('parses Wallet IDs and rejects unknown kinds and empty descriptions', function parseWalletIds() {
    assert.equal(parseAppleWalletIds(undefined), null);
    assert.deepEqual(
      parseAppleWalletIds({ merchantIds: { 'merchant.com.demo.app': 'Demo Pay' } }),
      {
        merchantIds: { 'merchant.com.demo.app': 'Demo Pay' },
      },
    );
    assert.throws(
      function parseUnknownKind() {
        parseAppleWalletIds({ cloudContainers: {} });
      },
      // Matches the error that names the unknown cloudContainers field.
      /ios\.walletIds has unknown fields: cloudContainers/,
    );
    assert.throws(
      function parseEmptyDescription() {
        parseAppleWalletIds({ passTypeIds: { 'pass.com.demo.app': '' } });
      },
      // Matches the error that names the pass type ID with no description.
      /ios\.walletIds\.passTypeIds\.pass\.com\.demo\.app/,
    );
  });
});
