import { pickAttribute, pickCreatedResource, type AppleResource } from '#src/apple/documents';
import type { AppleRequestClient } from '#src/apple/client';
import type { AppleCustomProductPage } from '#src/apple/custom-product-pages/settings';
import type { LiveCustomProductPage } from '#src/apple/custom-product-pages/live-state';
import { listVisibleChanges } from '#src/apple/custom-product-pages/changes';

/** The id that ties the new version to its localizations inside one create request. */
const NEW_VERSION_LOCAL_ID = '${new-version}';

/** One page to create or update, with what App Store Connect has now. */
export interface CustomProductPageWrite {
  pageName: string;
  plannedPage: AppleCustomProductPage;
  livePage: LiveCustomProductPage | null;
}

/**
 * Creates a missing page or updates a changed one.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-appcustomproductpages-_id_
 */
export async function saveCustomProductPage(
  client: AppleRequestClient,
  appId: string,
  pageWrite: CustomProductPageWrite,
): Promise<void> {
  const { pageName, plannedPage, livePage } = pageWrite;
  let pageId: string;

  if (livePage != null) {
    pageId = livePage.page.id;
    await saveVersionChanges(client, plannedPage, livePage);
  } else {
    pageId = await createCustomProductPage({ client, appId, pageName, plannedPage });
  }

  const visibleChanges = listVisibleChanges(pageName, plannedPage, livePage);

  if (visibleChanges.length > 0) {
    await client.request('PATCH', `/appCustomProductPages/${pageId}`, {
      data: {
        type: 'appCustomProductPages',
        id: pageId,
        attributes: { visible: plannedPage.visible },
      },
    });
  }
}

interface CreateCustomProductPageOptions {
  client: AppleRequestClient;
  appId: string;
  pageName: string;
  plannedPage: AppleCustomProductPage;
}

/**
 * Creates the page with its first version and every locale in one request.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-appcustomproductpages
 */
async function createCustomProductPage({
  client,
  appId,
  pageName,
  plannedPage,
}: CreateCustomProductPageOptions): Promise<string> {
  const versionLink = {
    data: { type: 'appCustomProductPageVersions', id: NEW_VERSION_LOCAL_ID },
  };
  const versionAttributes: Record<string, string> = {};
  const plannedDeepLink = plannedPage.deepLink;

  if (plannedDeepLink != null) {
    versionAttributes['deepLink'] = plannedDeepLink;
  }

  const newLocalizations = Object.entries(plannedPage.localizations).map(
    function createNewLocalization([locale, plannedLocalization]) {
      return {
        type: 'appCustomProductPageLocalizations',
        id: `\${new-localization-${locale}}`,
        attributes: { locale, promotionalText: plannedLocalization.promotionalText },
        relationships: { appCustomProductPageVersion: versionLink },
      };
    },
  );
  const createdDocument = await client.request('POST', '/appCustomProductPages', {
    data: {
      type: 'appCustomProductPages',
      attributes: { name: pageName },
      relationships: {
        app: { data: { type: 'apps', id: appId } },
        appCustomProductPageVersions: { data: [versionLink.data] },
      },
    },
    included: [
      {
        type: 'appCustomProductPageVersions',
        id: NEW_VERSION_LOCAL_ID,
        attributes: versionAttributes,
      },
      ...newLocalizations,
    ],
  });

  return pickCreatedResource(createdDocument).id;
}

/**
 * Updates the deep link and the text of the version being prepared.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-appcustomproductpageversions-_id_
 */
async function saveVersionChanges(
  client: AppleRequestClient,
  plannedPage: AppleCustomProductPage,
  livePage: LiveCustomProductPage,
): Promise<void> {
  const liveVersion = livePage.version;

  if (liveVersion == null) {
    throw new Error(
      `The custom product page ${livePage.page.id} has no version. Create one in App Store Connect, then run sync again.`,
    );
  }

  const plannedDeepLink = plannedPage.deepLink;
  const isDeepLinkChanged =
    plannedDeepLink != null && plannedDeepLink != pickAttribute(liveVersion, 'deepLink');

  if (isDeepLinkChanged) {
    await client.request('PATCH', `/appCustomProductPageVersions/${liveVersion.id}`, {
      data: {
        type: 'appCustomProductPageVersions',
        id: liveVersion.id,
        attributes: { deepLink: plannedDeepLink },
      },
    });
  }

  for (const [locale, plannedLocalization] of Object.entries(plannedPage.localizations)) {
    // biome-ignore lint/performance/noAwaitInLoops: one locale at a time keeps a failure easy to trace.
    await saveVersionLocalization({
      client,
      versionId: liveVersion.id,
      locale,
      localizationWrite: {
        promotionalText: plannedLocalization.promotionalText,
        liveLocalization: livePage.localizations.get(locale) ?? null,
      },
    });
  }
}

interface SaveVersionLocalizationOptions {
  client: AppleRequestClient;
  versionId: string;
  locale: string;
  localizationWrite: { promotionalText: string; liveLocalization: AppleResource | null };
}

/**
 * Creates a missing localization or updates changed text.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-appcustomproductpagelocalizations
 * @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-appcustomproductpagelocalizations-_id_
 */
async function saveVersionLocalization({
  client,
  versionId,
  locale,
  localizationWrite,
}: SaveVersionLocalizationOptions): Promise<void> {
  const { promotionalText: promotionalMessage, liveLocalization } = localizationWrite;

  if (liveLocalization != null) {
    if (promotionalMessage != pickAttribute(liveLocalization, 'promotionalText')) {
      await client.request('PATCH', `/appCustomProductPageLocalizations/${liveLocalization.id}`, {
        data: {
          type: 'appCustomProductPageLocalizations',
          id: liveLocalization.id,
          attributes: { promotionalText: promotionalMessage },
        },
      });
    }

    return;
  }

  await client.request('POST', '/appCustomProductPageLocalizations', {
    data: {
      type: 'appCustomProductPageLocalizations',
      attributes: { locale, promotionalText: promotionalMessage },
      relationships: {
        appCustomProductPageVersion: {
          data: { type: 'appCustomProductPageVersions', id: versionId },
        },
      },
    },
  });
}
