// EU alternative distribution settings that launch keeps in line with
// ios.euDistribution in launch.config.ts: the team's web distribution domains, the
// app's alternative distribution public key, and its marketplace catalog URL.
// launch creates what is missing and updates the catalog URL. Apple cannot rename a
// domain or replace a key in place, and launch never deletes either, so such a
// change stops the plan until it is removed in App Store Connect.

import {
  isMissingResource,
  pickAttribute,
  pickNextPageUrl,
  pickResources,
  pickSingleResource,
  type AppleReleaseClient,
  type AppleResource,
} from '#src/apple/client';
import type { LaunchSettings } from '#src/settings/launch-settings';
import type {
  CapturedStoreSettings,
  StoreAccess,
  StoreChange,
  StoreSurface,
  SurfacePlan,
} from '#src/store-sync/store-surface';
import { requireFields, requireKnownFields, requireString } from '#src/unknown-fields';

const APPLE_EU_DISTRIBUTION_LABEL = 'ios.euDistribution';

const EU_DISTRIBUTION_FIELDS = ['domains', 'publicKey', 'catalogUrl'] as const;

/** Each web distribution domain, such as apps.example.com, with its reference name. */
export type DistributionDomainNames = Record<string, string>;

/** The EU alternative distribution settings of the team and the app. */
export interface AppleEuDistribution {
  domains?: DistributionDomainNames;
  publicKey?: string;
  catalogUrl?: string;
}

/** The live alternative distribution resources of the app. */
interface LiveAppDistribution {
  appId: string;
  publicKey: string | null;
  catalog: AppleResource | null;
}

export function parseAppleEuDistribution(candidate: unknown): AppleEuDistribution | null {
  const isMissing = candidate == null;

  if (isMissing) {
    return null;
  }

  const fields = requireKnownFields(candidate, EU_DISTRIBUTION_FIELDS, APPLE_EU_DISTRIBUTION_LABEL);
  const euDistribution: AppleEuDistribution = {};
  const hasDomains = fields['domains'] != null;

  if (hasDomains) {
    euDistribution.domains = parseDistributionDomainNames(fields['domains']);
  }

  const hasPublicKey = fields['publicKey'] != null;

  if (hasPublicKey) {
    euDistribution.publicKey = requireString(
      fields,
      'publicKey',
      `${APPLE_EU_DISTRIBUTION_LABEL}.publicKey`,
    );
  }

  const hasCatalogUrl = fields['catalogUrl'] != null;

  if (hasCatalogUrl) {
    euDistribution.catalogUrl = requireString(
      fields,
      'catalogUrl',
      `${APPLE_EU_DISTRIBUTION_LABEL}.catalogUrl`,
    );
  }

  return euDistribution;
}

function parseDistributionDomainNames(candidate: unknown): DistributionDomainNames {
  const label = `${APPLE_EU_DISTRIBUTION_LABEL}.domains`;
  const fields = requireFields(candidate, label);
  const domainNames: DistributionDomainNames = {};

  for (const domain of Object.keys(fields)) {
    domainNames[domain] = requireString(fields, domain, `${label}.${domain}`);
  }

  return domainNames;
}

export const appleEuDistributionSurface: StoreSurface = {
  name: 'EU distribution',
  store: 'apple',
  planChanges: planAppleEuDistribution,
  captureLiveSettings: captureAppleEuDistribution,
};

async function planAppleEuDistribution(
  settings: LaunchSettings,
  storeAccess: StoreAccess,
): Promise<SurfacePlan | null> {
  const iosApp = settings.ios;
  const plannedDistribution = iosApp?.euDistribution;
  const hasNoPlannedDistribution = iosApp == null || plannedDistribution == null;

  if (hasNoPlannedDistribution) {
    return null;
  }

  const client = await storeAccess.getAppleClient();
  const changes: StoreChange[] = [];
  const missingDomains: DistributionDomainNames = {};
  const plannedDomains = plannedDistribution.domains;
  const hasPlannedDomains = plannedDomains != null;

  if (hasPlannedDomains) {
    const liveDomains = await listDistributionDomains(client);

    for (const [domain, plannedName] of Object.entries(plannedDomains)) {
      const liveName = liveDomains.get(domain) ?? null;
      const isMissingDomain = liveName == null;

      if (isMissingDomain) {
        changes.push({ field: `domains.${domain}`, live: null, planned: plannedName });
        missingDomains[domain] = plannedName;
        continue;
      }

      const isRenamed = liveName != plannedName;

      if (isRenamed) {
        throw new Error(
          `Apple cannot rename the web distribution domain ${domain} from "${liveName}" to "${plannedName}". Delete it in App Store Connect, then run sync again.`,
        );
      }
    }
  }

  const appDistribution = await getLiveAppDistribution(client, iosApp.bundleId);
  const plannedPublicKey = plannedDistribution.publicKey ?? null;
  const isPublicKeyChanged =
    plannedPublicKey != null && plannedPublicKey != appDistribution.publicKey;

  if (isPublicKeyChanged) {
    const hasLivePublicKey = appDistribution.publicKey != null;

    if (hasLivePublicKey) {
      throw new Error(
        'Apple cannot replace the alternative distribution key of this app. Delete it in App Store Connect, then run sync again.',
      );
    }

    changes.push({ field: 'publicKey', live: null, planned: plannedPublicKey });
  }

  const plannedCatalogUrl = plannedDistribution.catalogUrl ?? null;
  const liveCatalogUrl = pickAttribute(appDistribution.catalog, 'catalogUrl');
  const isCatalogUrlChanged = plannedCatalogUrl != null && plannedCatalogUrl != liveCatalogUrl;

  if (isCatalogUrlChanged) {
    changes.push({ field: 'catalogUrl', live: liveCatalogUrl, planned: plannedCatalogUrl });
  }

  async function applyChanges(): Promise<void> {
    for (const [domain, referenceName] of Object.entries(missingDomains)) {
      // biome-ignore lint/performance/noAwaitInLoops: one domain at a time keeps a failure easy to trace.
      await createDistributionDomain(client, domain, referenceName);
    }

    const hasNewPublicKey = isPublicKeyChanged && plannedPublicKey != null;

    if (hasNewPublicKey) {
      await createDistributionKey(client, appDistribution.appId, plannedPublicKey);
    }

    const hasNewCatalogUrl = isCatalogUrlChanged && plannedCatalogUrl != null;

    if (hasNewCatalogUrl) {
      await saveCatalogUrl(client, appDistribution, plannedCatalogUrl);
    }
  }

  return {
    surface: appleEuDistributionSurface.name,
    store: appleEuDistributionSurface.store,
    changes,
    manualBlockers: [],
    applyChanges,
  };
}

/** Reads the live value of each configured EU distribution setting that exists. */
async function captureAppleEuDistribution(
  settings: LaunchSettings,
  storeAccess: StoreAccess,
): Promise<CapturedStoreSettings> {
  const iosApp = settings.ios;
  const plannedDistribution = iosApp?.euDistribution;
  const hasNoPlannedDistribution = iosApp == null || plannedDistribution == null;

  if (hasNoPlannedDistribution) {
    throw new Error(
      'launch.config.ts has no ios.euDistribution, so there are no EU distribution settings to save.',
    );
  }

  const client = await storeAccess.getAppleClient();
  const euDistribution: AppleEuDistribution = {};
  const plannedDomains = plannedDistribution.domains;
  const hasPlannedDomains = plannedDomains != null;

  if (hasPlannedDomains) {
    const liveDomains = await listDistributionDomains(client);
    const liveDomainNames: DistributionDomainNames = {};

    for (const domain of Object.keys(plannedDomains)) {
      const liveName = liveDomains.get(domain);
      const hasLiveName = liveName != null;

      if (hasLiveName) {
        liveDomainNames[domain] = liveName;
      }
    }

    euDistribution.domains = liveDomainNames;
  }

  const appDistribution = await getLiveAppDistribution(client, iosApp.bundleId);
  const livePublicKey = appDistribution.publicKey;
  const hasLivePublicKey = livePublicKey != null;

  if (hasLivePublicKey) {
    euDistribution.publicKey = livePublicKey;
  }

  const liveCatalogUrl = pickAttribute(appDistribution.catalog, 'catalogUrl');
  const hasLiveCatalogUrl = liveCatalogUrl != null;

  if (hasLiveCatalogUrl) {
    euDistribution.catalogUrl = liveCatalogUrl;
  }

  return { ios: { euDistribution } };
}

/**
 * Every web distribution domain of the team, with its reference name, keyed by domain.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-alternativedistributiondomains
 */
async function listDistributionDomains(client: AppleReleaseClient): Promise<Map<string, string>> {
  const liveDomains = new Map<string, string>();
  let pageUrl: string | null =
    '/alternativeDistributionDomains?fields[alternativeDistributionDomains]=domain,referenceName&limit=200';

  while (pageUrl != null) {
    // biome-ignore lint/performance/noAwaitInLoops: each page names the next one.
    const pageDocument = await client.request('GET', pageUrl);

    for (const domainResource of pickResources(pageDocument)) {
      const domain = pickAttribute(domainResource, 'domain');
      const referenceName = pickAttribute(domainResource, 'referenceName');
      const isNamedDomain = domain != null && referenceName != null;

      if (isNamedDomain) {
        liveDomains.set(domain, referenceName);
      }
    }

    pageUrl = pickNextPageUrl(pageDocument);
  }

  return liveDomains;
}

/**
 * The app's alternative distribution key and marketplace search detail, when they exist.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-alternativedistributionkey
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-marketplacesearchdetail
 */
async function getLiveAppDistribution(
  client: AppleReleaseClient,
  bundleId: string,
): Promise<LiveAppDistribution> {
  const app = await client.findApp(bundleId);
  const keyResource = await getOptionalAppResource(
    client,
    `/apps/${app.id}/alternativeDistributionKey`,
  );
  const catalog = await getOptionalAppResource(client, `/apps/${app.id}/marketplaceSearchDetail`);

  return { appId: app.id, publicKey: pickAttribute(keyResource, 'publicKey'), catalog };
}

/** Apple answers 404, or an empty document, when the app has no such resource yet. */
async function getOptionalAppResource(
  client: AppleReleaseClient,
  path: string,
): Promise<AppleResource | null> {
  try {
    const appResourceDocument = await client.request('GET', path);

    return pickSingleResource(appResourceDocument);
  } catch (error) {
    const isAbsent = isMissingResource(error);

    if (isAbsent) {
      return null;
    }

    throw error;
  }
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-alternativedistributiondomains */
async function createDistributionDomain(
  client: AppleReleaseClient,
  domain: string,
  referenceName: string,
): Promise<void> {
  await client.request('POST', '/alternativeDistributionDomains', {
    data: { type: 'alternativeDistributionDomains', attributes: { domain, referenceName } },
  });
}

/** @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-alternativedistributionkeys */
async function createDistributionKey(
  client: AppleReleaseClient,
  appId: string,
  publicKey: string,
): Promise<void> {
  await client.request('POST', '/alternativeDistributionKeys', {
    data: {
      type: 'alternativeDistributionKeys',
      attributes: { publicKey },
      relationships: { app: { data: { type: 'apps', id: appId } } },
    },
  });
}

/**
 * Creates the marketplace search detail, or updates its catalog URL.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-marketplacesearchdetails
 * @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-marketplacesearchdetails-_id_
 */
async function saveCatalogUrl(
  client: AppleReleaseClient,
  appDistribution: LiveAppDistribution,
  catalogUrl: string,
): Promise<void> {
  const liveCatalog = appDistribution.catalog;
  const hasLiveCatalog = liveCatalog != null;

  if (hasLiveCatalog) {
    await client.request('PATCH', `/marketplaceSearchDetails/${liveCatalog.id}`, {
      data: { type: 'marketplaceSearchDetails', id: liveCatalog.id, attributes: { catalogUrl } },
    });

    return;
  }

  await client.request('POST', '/marketplaceSearchDetails', {
    data: {
      type: 'marketplaceSearchDetails',
      attributes: { catalogUrl },
      relationships: { app: { data: { type: 'apps', id: appDistribution.appId } } },
    },
  });
}
