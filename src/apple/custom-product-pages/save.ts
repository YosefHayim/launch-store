import { pickCreatedResource } from '#src/apple/connection/documents';
import type { AppleRequestClient } from '#src/apple/connection/client';
import { saveAppleLocalization } from '#src/apple/connection/localizations';
import type { AppleCustomProductPage } from '#src/apple/custom-product-pages/settings';
import type { LiveCustomProductPage } from '#src/apple/custom-product-pages/live-state';
import type { PageVersionChanges } from '#src/apple/custom-product-pages/changes';

/** The id that ties the new version to its localizations inside one create request. */
const NEW_VERSION_LOCAL_ID = '${new-version}';

/** One page to create or update, with what App Store Connect has now and what the plan showed. */
export interface CustomProductPageWrite {
  pageName: string;
  plannedPage: AppleCustomProductPage;
  livePage: LiveCustomProductPage | null;
  isVisibleChanged: boolean;
  versionChanges: PageVersionChanges;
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
    await saveVersionChanges(client, livePage, pageWrite.versionChanges);
  } else {
    pageId = await createCustomProductPage({ client, appId, pageName, plannedPage });
  }

  if (pageWrite.isVisibleChanged) {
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
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-appcustomproductpagelocalizations
 * @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-appcustomproductpagelocalizations-_id_
 */
async function saveVersionChanges(
  client: AppleRequestClient,
  livePage: LiveCustomProductPage,
  { changedDeepLink, changedPromotionalTexts }: PageVersionChanges,
): Promise<void> {
  const liveVersion = livePage.version;

  if (liveVersion == null) {
    throw new Error(
      `The custom product page ${livePage.page.id} has no version. Create one in App Store Connect, then run sync again.`,
    );
  }

  if (changedDeepLink != null) {
    await client.request('PATCH', `/appCustomProductPageVersions/${liveVersion.id}`, {
      data: {
        type: 'appCustomProductPageVersions',
        id: liveVersion.id,
        attributes: { deepLink: changedDeepLink },
      },
    });
  }

  for (const { locale, promotionalText, liveLocalization } of changedPromotionalTexts) {
    // biome-ignore lint/performance/noAwaitInLoops: one locale at a time keeps a failure easy to trace.
    await saveAppleLocalization(client, {
      type: 'appCustomProductPageLocalizations',
      locale,
      liveLocalization,
      attributes: { promotionalText },
      parent: {
        relationshipName: 'appCustomProductPageVersion',
        type: 'appCustomProductPageVersions',
        id: liveVersion.id,
      },
    });
  }
}
