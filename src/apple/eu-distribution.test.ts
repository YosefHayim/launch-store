import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { createAppleReply, createTestAppleCredentials } from '#src/apple/connection/apple-api.fake';
import { AppleClient } from '#src/apple/connection/client';
import {
  appleEuDistributionSurface,
  parseAppleEuDistribution,
  type AppleEuDistribution,
} from '#src/apple/eu-distribution';
import type { IosAppSettings } from '#src/settings/ios-app';
import type { LaunchSettings } from '#src/settings/launch-settings';
import type { StoreAccess } from '#src/store-sync/store-surface';
import { createFakeStoreAccess } from '#src/store-sync/store-access.fake';
import { parseDocument } from '#src/unknown-fields';

interface SentAppleChange {
  route: string;
  sentDocument: unknown;
}

const DEMO_PUBLIC_KEY = 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEdemo';

function createEuDistributionSettings(euDistribution: AppleEuDistribution | null): LaunchSettings {
  const iosApp: IosAppSettings = {
    name: 'Demo',
    bundleId: 'com.demo.app',
    version: '1.0.0',
    buildNumber: 1,
    scheme: 'Demo',
    projectPath: '.',
  };
  const hasEuDistribution = euDistribution != null;

  if (hasEuDistribution) {
    iosApp.euDistribution = euDistribution;
  }

  return { name: 'Demo', projectPath: '.', ios: iosApp };
}

describe('Apple EU distribution', function describeAppleEuDistribution() {
  let liveDomainPages: unknown[][];
  let liveKey: unknown;
  let liveCatalog: unknown;
  let appleFetch: ReturnType<typeof mock.fn<typeof fetch>>;
  let storeAccess: StoreAccess;

  beforeEach(function createAppleStoreAccess() {
    liveDomainPages = [[]];
    liveKey = null;
    liveCatalog = null;
    appleFetch = mock.fn<typeof fetch>(
      async function replyLikeAppStoreConnect(requestTarget, init) {
        const url = new URL(String(requestTarget));
        const route = `${init?.method ?? 'GET'} ${url.pathname}`;

        switch (route) {
          case 'GET /v1/alternativeDistributionDomains': {
            const pageNumber = Number(url.searchParams.get('page') ?? '0');
            const pageDomains = liveDomainPages[pageNumber] ?? [];
            const hasNextPage = pageNumber + 1 < liveDomainPages.length;
            let links = {};

            if (hasNextPage) {
              links = {
                next: `https://api.appstoreconnect.apple.com/v1/alternativeDistributionDomains?page=${pageNumber + 1}`,
              };
            }

            return createAppleReply({ data: pageDomains, links });
          }
          case 'GET /v1/apps':
            return createAppleReply({
              data: [{ type: 'apps', id: 'app-1', attributes: { bundleId: 'com.demo.app' } }],
            });
          case 'GET /v1/apps/app-1/alternativeDistributionKey': {
            const hasNoLiveKey = liveKey == null;

            if (hasNoLiveKey) {
              return createAppleReply({ errors: [{ detail: 'No key' }] }, 404);
            }

            return createAppleReply({ data: liveKey });
          }
          case 'GET /v1/apps/app-1/marketplaceSearchDetail':
            return createAppleReply({ data: liveCatalog });
          case 'POST /v1/alternativeDistributionDomains':
            return createAppleReply(
              {
                data: { type: 'alternativeDistributionDomains', id: 'domain-new', attributes: {} },
              },
              201,
            );
          case 'POST /v1/alternativeDistributionKeys':
            return createAppleReply(
              { data: { type: 'alternativeDistributionKeys', id: 'key-new', attributes: {} } },
              201,
            );
          case 'POST /v1/marketplaceSearchDetails':
            return createAppleReply(
              { data: { type: 'marketplaceSearchDetails', id: 'catalog-new', attributes: {} } },
              201,
            );
          case 'PATCH /v1/marketplaceSearchDetails/catalog-live':
            return createAppleReply({
              data: { type: 'marketplaceSearchDetails', id: 'catalog-live', attributes: {} },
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

  it('skips the surface when launch.config.ts has no EU distribution settings', async function skipUndeclaredEuDistribution() {
    const surfacePlan = await appleEuDistributionSurface.planChanges(
      createEuDistributionSettings(null),
      storeAccess,
    );

    assert.equal(surfacePlan, null);
    assert.equal(appleFetch.mock.callCount(), 0);
  });

  it('adds a missing domain and key, and creates the catalog URL', async function createEuDistribution() {
    liveDomainPages = [
      [
        {
          type: 'alternativeDistributionDomains',
          id: 'domain-other',
          attributes: { domain: 'other.demo.com', referenceName: 'Other' },
        },
      ],
      [
        {
          type: 'alternativeDistributionDomains',
          id: 'domain-live',
          attributes: { domain: 'apps.demo.com', referenceName: 'Demo site' },
        },
      ],
    ];

    const surfacePlan = await appleEuDistributionSurface.planChanges(
      createEuDistributionSettings({
        domains: { 'apps.demo.com': 'Demo site', 'cdn.demo.com': 'Demo CDN' },
        publicKey: DEMO_PUBLIC_KEY,
        catalogUrl: 'https://apps.demo.com/catalog.json',
      }),
      storeAccess,
    );

    assert.ok(surfacePlan != null);
    assert.deepEqual(surfacePlan.changes, [
      { field: 'domains.cdn.demo.com', live: null, planned: 'Demo CDN' },
      { field: 'publicKey', live: null, planned: DEMO_PUBLIC_KEY },
      { field: 'catalogUrl', live: null, planned: 'https://apps.demo.com/catalog.json' },
    ]);

    await surfacePlan.applyChanges();

    const appRelationship = { app: { data: { type: 'apps', id: 'app-1' } } };
    assert.deepEqual(listSentChanges(), [
      {
        route: 'POST /v1/alternativeDistributionDomains',
        sentDocument: {
          data: {
            type: 'alternativeDistributionDomains',
            attributes: { domain: 'cdn.demo.com', referenceName: 'Demo CDN' },
          },
        },
      },
      {
        route: 'POST /v1/alternativeDistributionKeys',
        sentDocument: {
          data: {
            type: 'alternativeDistributionKeys',
            attributes: { publicKey: DEMO_PUBLIC_KEY },
            relationships: appRelationship,
          },
        },
      },
      {
        route: 'POST /v1/marketplaceSearchDetails',
        sentDocument: {
          data: {
            type: 'marketplaceSearchDetails',
            attributes: { catalogUrl: 'https://apps.demo.com/catalog.json' },
            relationships: appRelationship,
          },
        },
      },
    ]);
  });

  it('updates a changed catalog URL and keeps a matching key', async function updateCatalogUrl() {
    liveKey = {
      type: 'alternativeDistributionKeys',
      id: 'key-live',
      attributes: { publicKey: DEMO_PUBLIC_KEY },
    };
    liveCatalog = {
      type: 'marketplaceSearchDetails',
      id: 'catalog-live',
      attributes: { catalogUrl: 'https://apps.demo.com/old.json' },
    };

    const surfacePlan = await appleEuDistributionSurface.planChanges(
      createEuDistributionSettings({
        publicKey: DEMO_PUBLIC_KEY,
        catalogUrl: 'https://apps.demo.com/catalog.json',
      }),
      storeAccess,
    );

    assert.ok(surfacePlan != null);
    assert.deepEqual(surfacePlan.changes, [
      {
        field: 'catalogUrl',
        live: 'https://apps.demo.com/old.json',
        planned: 'https://apps.demo.com/catalog.json',
      },
    ]);

    await surfacePlan.applyChanges();

    assert.deepEqual(listSentChanges(), [
      {
        route: 'PATCH /v1/marketplaceSearchDetails/catalog-live',
        sentDocument: {
          data: {
            type: 'marketplaceSearchDetails',
            id: 'catalog-live',
            attributes: { catalogUrl: 'https://apps.demo.com/catalog.json' },
          },
        },
      },
    ]);
  });

  it('stops the plan when a domain is renamed or the key is replaced', async function rejectChangesAppleCannotMake() {
    liveDomainPages = [
      [
        {
          type: 'alternativeDistributionDomains',
          id: 'domain-live',
          attributes: { domain: 'apps.demo.com', referenceName: 'Demo site' },
        },
      ],
    ];
    liveKey = {
      type: 'alternativeDistributionKeys',
      id: 'key-live',
      attributes: { publicKey: 'MFkwOldKey' },
    };

    await assert.rejects(
      appleEuDistributionSurface.planChanges(
        createEuDistributionSettings({ domains: { 'apps.demo.com': 'New name' } }),
        storeAccess,
      ),
      // Matches the refusal to rename the apps.demo.com domain.
      /cannot rename the web distribution domain apps\.demo\.com/,
    );
    await assert.rejects(
      appleEuDistributionSurface.planChanges(
        createEuDistributionSettings({ publicKey: DEMO_PUBLIC_KEY }),
        storeAccess,
      ),
      // Matches the refusal to replace the alternative distribution key.
      /cannot replace the alternative distribution key/,
    );
    assert.deepEqual(listSentChanges(), []);
  });

  it('captures the live value of each configured setting that exists', async function captureEuDistribution() {
    liveDomainPages = [
      [
        {
          type: 'alternativeDistributionDomains',
          id: 'domain-live',
          attributes: { domain: 'apps.demo.com', referenceName: 'Live site' },
        },
      ],
    ];
    liveKey = {
      type: 'alternativeDistributionKeys',
      id: 'key-live',
      attributes: { publicKey: DEMO_PUBLIC_KEY },
    };

    const capturedSettings = await appleEuDistributionSurface.captureLiveSettings?.(
      createEuDistributionSettings({
        domains: { 'apps.demo.com': 'Demo site', 'cdn.demo.com': 'Demo CDN' },
        publicKey: DEMO_PUBLIC_KEY,
        catalogUrl: 'https://apps.demo.com/catalog.json',
      }),
      storeAccess,
    );

    assert.deepEqual(capturedSettings, {
      ios: {
        euDistribution: { domains: { 'apps.demo.com': 'Live site' }, publicKey: DEMO_PUBLIC_KEY },
      },
    });
  });

  it('parses EU distribution settings and rejects unknown fields and empty values', function parseEuDistribution() {
    assert.equal(parseAppleEuDistribution(undefined), null);
    assert.deepEqual(parseAppleEuDistribution({ domains: { 'apps.demo.com': 'Demo site' } }), {
      domains: { 'apps.demo.com': 'Demo site' },
    });
    assert.throws(
      function parseUnknownField() {
        parseAppleEuDistribution({ webhooks: [] });
      },
      // Matches the error that names the unknown webhooks field.
      /ios\.euDistribution has unknown fields: webhooks/,
    );
    assert.throws(
      function parseEmptyReferenceName() {
        parseAppleEuDistribution({ domains: { 'apps.demo.com': '' } });
      },
      // Matches the error that names the domain with no reference name.
      /ios\.euDistribution\.domains\.apps\.demo\.com/,
    );
    assert.throws(
      function parseEmptyCatalogUrl() {
        parseAppleEuDistribution({ catalogUrl: '' });
      },
      // Matches the error that names the empty catalog URL.
      /ios\.euDistribution\.catalogUrl/,
    );
  });
});
