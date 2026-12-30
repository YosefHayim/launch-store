import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { createAppleReply, createTestAppleCredentials } from '#src/apple/connection/apple-api.fake';
import { AppleClient } from '#src/apple/connection/client';
import { appleCustomProductPagesSurface } from '#src/apple/custom-product-pages/surface';
import {
  parseAppleCustomProductPages,
  type AppleCustomProductPage,
  type AppleCustomProductPages,
} from '#src/apple/custom-product-pages/settings';
import type { IosAppSettings } from '#src/settings/ios-app';
import type { LaunchSettings } from '#src/settings/launch-settings';
import type { StoreAccess } from '#src/store-sync/store-surface';
import { createFakeStoreAccess } from '#src/store-sync/store-access.fake';
import { parseDocument } from '#src/unknown-fields';

interface SentAppleChange {
  route: string;
  sentDocument: unknown;
}

function createWinterSalePage(): AppleCustomProductPage {
  return {
    deepLink: 'demo://winter-sale',
    localizations: { 'en-US': { promotionalText: 'Save on every winter plan.' } },
  };
}

function createCustomProductPageSettings(
  customProductPages: AppleCustomProductPages | null,
): LaunchSettings {
  const iosApp: IosAppSettings = {
    name: 'Demo',
    bundleId: 'com.demo.app',
    version: '1.0.0',
    buildNumber: 1,
    scheme: 'Demo',
    projectPath: '.',
  };
  const hasCustomProductPages = customProductPages != null;

  if (hasCustomProductPages) {
    iosApp.customProductPages = customProductPages;
  }

  return { name: 'Demo', projectPath: '.', ios: iosApp };
}

function createLiveVersion(versionStatus: string): unknown {
  return {
    type: 'appCustomProductPageVersions',
    id: 'version-live',
    attributes: { version: '2', state: versionStatus, deepLink: 'demo://winter' },
  };
}

describe('Apple custom product pages', function describeAppleCustomProductPages() {
  let livePages: unknown[];
  let liveVersions: unknown[];
  let liveLocalizations: unknown[];
  let appleFetch: ReturnType<typeof mock.fn<typeof fetch>>;
  let storeAccess: StoreAccess;

  beforeEach(function createAppleStoreAccess() {
    livePages = [];
    liveVersions = [];
    liveLocalizations = [];
    appleFetch = mock.fn<typeof fetch>(
      async function replyLikeAppStoreConnect(requestTarget, init) {
        const url = new URL(String(requestTarget));
        const route = `${init?.method ?? 'GET'} ${url.pathname}`;

        switch (route) {
          case 'GET /v1/apps':
            return createAppleReply({
              data: [{ type: 'apps', id: 'app-1', attributes: { bundleId: 'com.demo.app' } }],
            });
          case 'GET /v1/apps/app-1/appCustomProductPages':
            return createAppleReply({ data: livePages, links: {} });
          case 'GET /v1/appCustomProductPages/page-live/appCustomProductPageVersions':
            return createAppleReply({ data: liveVersions });
          case 'GET /v1/appCustomProductPageVersions/version-live/appCustomProductPageLocalizations':
            return createAppleReply({ data: liveLocalizations });
          case 'POST /v1/appCustomProductPages':
            return createAppleReply(
              { data: { type: 'appCustomProductPages', id: 'page-new', attributes: {} } },
              201,
            );
          case 'PATCH /v1/appCustomProductPages/page-new':
          case 'PATCH /v1/appCustomProductPages/page-live':
            return createAppleReply({
              data: { type: 'appCustomProductPages', id: 'page-live', attributes: {} },
            });
          case 'PATCH /v1/appCustomProductPageVersions/version-live':
            return createAppleReply({
              data: { type: 'appCustomProductPageVersions', id: 'version-live', attributes: {} },
            });
          case 'POST /v1/appCustomProductPageLocalizations':
            return createAppleReply(
              {
                data: {
                  type: 'appCustomProductPageLocalizations',
                  id: 'localization-new',
                  attributes: {},
                },
              },
              201,
            );
          case 'PATCH /v1/appCustomProductPageLocalizations/localization-english':
            return createAppleReply({
              data: {
                type: 'appCustomProductPageLocalizations',
                id: 'localization-english',
                attributes: {},
              },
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
      const sentDocumentString = init?.body;
      const hasSentDocument = sentDocumentString != null;

      if (hasSentDocument) {
        sentDocument = parseDocument(String(sentDocumentString), 'sent document');
      }

      sentChanges.push({ route: `${method} ${url.pathname}`, sentDocument });
    }

    return sentChanges;
  }

  it('skips the surface when launch.config.ts has no custom product pages', async function skipUndeclaredPages() {
    const surfacePlan = await appleCustomProductPagesSurface.planChanges(
      createCustomProductPageSettings(null),
      storeAccess,
    );

    assert.equal(surfacePlan, null);
    assert.equal(appleFetch.mock.callCount(), 0);
  });

  it('creates a missing page with its version and every locale in one request', async function createMissingPage() {
    const winterSale = createWinterSalePage();
    winterSale.visible = true;
    winterSale.localizations['fr-FR'] = { promotionalText: 'Profitez des offres d’hiver.' };

    const surfacePlan = await appleCustomProductPagesSurface.planChanges(
      createCustomProductPageSettings({ 'winter-sale': winterSale }),
      storeAccess,
    );

    assert.ok(surfacePlan != null);
    assert.deepEqual(surfacePlan.manualBlockers, []);
    assert.deepEqual(surfacePlan.changes, [
      { field: 'winter-sale.visible', live: null, planned: 'true' },
      { field: 'winter-sale.deepLink', live: null, planned: 'demo://winter-sale' },
      {
        field: 'winter-sale.localizations.en-US.promotionalText',
        live: null,
        planned: 'Save on every winter plan.',
      },
      {
        field: 'winter-sale.localizations.fr-FR.promotionalText',
        live: null,
        planned: 'Profitez des offres d’hiver.',
      },
    ]);

    await surfacePlan.applyChanges();

    const newVersionLink = {
      data: { type: 'appCustomProductPageVersions', id: '${new-version}' },
    };

    assert.deepEqual(listSentChanges(), [
      {
        route: 'POST /v1/appCustomProductPages',
        sentDocument: {
          data: {
            type: 'appCustomProductPages',
            attributes: { name: 'winter-sale' },
            relationships: {
              app: { data: { type: 'apps', id: 'app-1' } },
              appCustomProductPageVersions: { data: [newVersionLink.data] },
            },
          },
          included: [
            {
              type: 'appCustomProductPageVersions',
              id: '${new-version}',
              attributes: { deepLink: 'demo://winter-sale' },
            },
            {
              type: 'appCustomProductPageLocalizations',
              id: '${new-localization-en-US}',
              attributes: { locale: 'en-US', promotionalText: 'Save on every winter plan.' },
              relationships: { appCustomProductPageVersion: newVersionLink },
            },
            {
              type: 'appCustomProductPageLocalizations',
              id: '${new-localization-fr-FR}',
              attributes: { locale: 'fr-FR', promotionalText: 'Profitez des offres d’hiver.' },
              relationships: { appCustomProductPageVersion: newVersionLink },
            },
          ],
        },
      },
      {
        route: 'PATCH /v1/appCustomProductPages/page-new',
        sentDocument: {
          data: { type: 'appCustomProductPages', id: 'page-new', attributes: { visible: true } },
        },
      },
    ]);
  });

  it('updates the deep link, text, and visibility of a page being prepared', async function updatePreparedPage() {
    livePages = [
      {
        type: 'appCustomProductPages',
        id: 'page-live',
        attributes: { name: 'winter-sale', visible: false },
      },
    ];
    liveVersions = [
      {
        type: 'appCustomProductPageVersions',
        id: 'version-approved',
        attributes: { version: '1', state: 'APPROVED', deepLink: 'demo://old' },
      },
      createLiveVersion('PREPARE_FOR_SUBMISSION'),
    ];
    liveLocalizations = [
      {
        type: 'appCustomProductPageLocalizations',
        id: 'localization-english',
        attributes: { locale: 'en-US', promotionalText: 'Save on winter plans.' },
      },
    ];
    const winterSale = createWinterSalePage();
    winterSale.visible = true;
    winterSale.localizations['de-DE'] = { promotionalText: 'Spare im Winter.' };

    const surfacePlan = await appleCustomProductPagesSurface.planChanges(
      createCustomProductPageSettings({ 'winter-sale': winterSale }),
      storeAccess,
    );

    assert.ok(surfacePlan != null);
    assert.deepEqual(surfacePlan.changes, [
      { field: 'winter-sale.visible', live: 'false', planned: 'true' },
      { field: 'winter-sale.deepLink', live: 'demo://winter', planned: 'demo://winter-sale' },
      {
        field: 'winter-sale.localizations.en-US.promotionalText',
        live: 'Save on winter plans.',
        planned: 'Save on every winter plan.',
      },
      {
        field: 'winter-sale.localizations.de-DE.promotionalText',
        live: null,
        planned: 'Spare im Winter.',
      },
    ]);

    await surfacePlan.applyChanges();

    assert.deepEqual(listSentChanges(), [
      {
        route: 'PATCH /v1/appCustomProductPageVersions/version-live',
        sentDocument: {
          data: {
            type: 'appCustomProductPageVersions',
            id: 'version-live',
            attributes: { deepLink: 'demo://winter-sale' },
          },
        },
      },
      {
        route: 'PATCH /v1/appCustomProductPageLocalizations/localization-english',
        sentDocument: {
          data: {
            type: 'appCustomProductPageLocalizations',
            id: 'localization-english',
            attributes: { promotionalText: 'Save on every winter plan.' },
          },
        },
      },
      {
        route: 'POST /v1/appCustomProductPageLocalizations',
        sentDocument: {
          data: {
            type: 'appCustomProductPageLocalizations',
            attributes: { locale: 'de-DE', promotionalText: 'Spare im Winter.' },
            relationships: {
              appCustomProductPageVersion: {
                data: { type: 'appCustomProductPageVersions', id: 'version-live' },
              },
            },
          },
        },
      },
      {
        route: 'PATCH /v1/appCustomProductPages/page-live',
        sentDocument: {
          data: { type: 'appCustomProductPages', id: 'page-live', attributes: { visible: true } },
        },
      },
    ]);
  });

  it('does not send a text that did not change', async function keepUnchangedText() {
    livePages = [
      { type: 'appCustomProductPages', id: 'page-live', attributes: { name: 'winter-sale' } },
    ];
    liveVersions = [createLiveVersion('PREPARE_FOR_SUBMISSION')];
    liveLocalizations = [
      {
        type: 'appCustomProductPageLocalizations',
        id: 'localization-english',
        attributes: { locale: 'en-US', promotionalText: 'Save on every winter plan.' },
      },
    ];

    const surfacePlan = await appleCustomProductPagesSurface.planChanges(
      createCustomProductPageSettings({ 'winter-sale': createWinterSalePage() }),
      storeAccess,
    );

    assert.ok(surfacePlan != null);

    await surfacePlan.applyChanges();

    const sentRoutes = listSentChanges().map(function pickRoute(sentChange) {
      return sentChange.route;
    });

    assert.deepEqual(sentRoutes, ['PATCH /v1/appCustomProductPageVersions/version-live']);
  });

  it('leaves out a page in review that would change, and still sends the other pages', async function leaveOutLockedPage() {
    livePages = [
      {
        type: 'appCustomProductPages',
        id: 'page-live',
        attributes: { name: 'winter-sale', visible: true },
      },
    ];
    liveVersions = [
      {
        type: 'appCustomProductPageVersions',
        id: 'version-replaced',
        attributes: { version: '1', state: 'REPLACED_WITH_NEW_VERSION', deepLink: 'demo://old' },
      },
      createLiveVersion('IN_REVIEW'),
    ];
    liveLocalizations = [
      {
        type: 'appCustomProductPageLocalizations',
        id: 'localization-english',
        attributes: { locale: 'en-US', promotionalText: 'Save on every winter plan.' },
      },
    ];
    const unchangedPage = createWinterSalePage();
    unchangedPage.deepLink = 'demo://winter';

    const unchangedPlan = await appleCustomProductPagesSurface.planChanges(
      createCustomProductPageSettings({ 'winter-sale': unchangedPage }),
      storeAccess,
    );

    assert.ok(unchangedPlan != null);
    assert.deepEqual(unchangedPlan.changes, []);

    const surfacePlan = await appleCustomProductPagesSurface.planChanges(
      createCustomProductPageSettings({
        'winter-sale': createWinterSalePage(),
        'spring-sale': createWinterSalePage(),
      }),
      storeAccess,
    );

    assert.ok(surfacePlan != null);

    const [blocker] = surfacePlan.manualBlockers;

    assert.equal(blocker?.code, 'APPLE_PRODUCT_PAGE_LOCKED');
    assert.equal(blocker?.leavesOut, 'item');
    assert.ok(blocker?.detail.includes('its latest version is IN_REVIEW'));

    const lockedPageChanges = surfacePlan.changes.filter(function isOfLockedPage(change) {
      return change.field.startsWith('winter-sale');
    });

    assert.deepEqual(lockedPageChanges, []);

    await surfacePlan.applyChanges();

    const sentChanges = JSON.stringify(listSentChanges());

    assert.ok(sentChanges.includes('spring-sale'));
    assert.equal(sentChanges.includes('version-live'), false);
    assert.equal(sentChanges.includes('localization-english'), false);
  });

  it('rejects unknown fields, a visible flag that is not true or false, and a page with no locale', function rejectInvalidPages() {
    assert.equal(parseAppleCustomProductPages(undefined), null);
    assert.throws(
      function parseUnknownField() {
        return parseAppleCustomProductPages({
          'winter-sale': { ...createWinterSalePage(), screenshots: ['sale.png'] },
        });
      },
      // The error names the unknown field.
      /ios\.customProductPages\.winter-sale has unknown fields: screenshots/,
    );
    assert.throws(
      function parseTextVisible() {
        return parseAppleCustomProductPages({
          'winter-sale': { ...createWinterSalePage(), visible: 'yes' },
        });
      },
      // The error names the visible field.
      /ios\.customProductPages\.winter-sale\.visible must be true or false/,
    );
    assert.throws(
      function parsePageWithNoLocale() {
        return parseAppleCustomProductPages({
          'winter-sale': { deepLink: 'demo://winter-sale', localizations: {} },
        });
      },
      // The error names the empty localizations.
      /ios\.customProductPages\.winter-sale\.localizations must have at least one locale/,
    );
  });
});
