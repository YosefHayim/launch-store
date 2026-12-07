// Google Play listing text that launch keeps in line with launch.config.ts: per
// language, the title, short and full description, and promo video link.

import type { androidpublisher_v3 } from '@googleapis/androidpublisher';

import {
  createAndroidPublisher,
  requireEditId,
  type PlayEditClient,
} from '#src/google-play/play-releases';
import type { LaunchSettings } from '#src/settings/launch-settings';
import type {
  StoreAccess,
  StoreChange,
  StoreSurface,
  SurfacePlan,
} from '#src/store-sync/store-surface';
import { requireFields, requireStringFields } from '#src/unknown-fields';

/** @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits.listings#Listing */
const PLAY_LISTING_FIELDS = ['title', 'shortDescription', 'fullDescription', 'video'] as const;

const PLAY_LISTING_LABEL = 'android.listing';

export type PlayListingField = (typeof PLAY_LISTING_FIELDS)[number];
export type PlayListing = Partial<Record<PlayListingField, string>>;

/** Keyed by Play language, such as en-US. */
export type PlayStoreListing = Record<string, PlayListing>;

type StoreListing = androidpublisher_v3.Schema$Listing;

export interface PlayStoreListingClient {
  edits: Pick<PlayEditClient['edits'], 'insert' | 'validate' | 'commit'> & {
    listings: {
      /** @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits.listings/list */
      list(listingLookup: {
        packageName: string;
        editId: string;
      }): Promise<{ data: { listings?: StoreListing[] } }>;

      /** @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits.listings/update */
      update(listingUpdate: {
        packageName: string;
        editId: string;
        language: string;
        requestBody: StoreListing;
      }): Promise<unknown>;
    };
  };
}

export function parsePlayStoreListing(candidate: unknown): PlayStoreListing | null {
  const isMissing = candidate == null;

  if (isMissing) {
    return null;
  }

  const listingByLanguage = requireFields(candidate, PLAY_LISTING_LABEL);
  const storeListing: PlayStoreListing = {};

  for (const [language, languageCandidate] of Object.entries(listingByLanguage)) {
    storeListing[language] = requireStringFields(
      languageCandidate,
      PLAY_LISTING_FIELDS,
      `${PLAY_LISTING_LABEL}.${language}`,
    );
  }

  return storeListing;
}

export function createPlayStoreListingClient(serviceAccountKey: string): PlayStoreListingClient {
  const client = createAndroidPublisher(serviceAccountKey);

  // Adapt overloaded SDK methods to the one call shape this CLI uses.
  return {
    edits: {
      async insert(appPackage) {
        return client.edits.insert(appPackage);
      },
      async validate(editToValidate) {
        await client.edits.validate(editToValidate);
      },
      async commit(editCommit) {
        await client.edits.commit(editCommit);
      },
      listings: {
        async list(listingLookup) {
          const listingsReply = await client.edits.listings.list(listingLookup);
          const listings = listingsReply.data.listings;
          const hasNoListings = listings == null;

          if (hasNoListings) {
            return { data: {} };
          }

          return { data: { listings } };
        },
        async update(listingUpdate) {
          await client.edits.listings.update(listingUpdate);
        },
      },
    },
  };
}

export const playStoreListingSurface: StoreSurface = {
  name: 'storeListing',
  store: 'google',
  planChanges: planPlayStoreListing,
};

async function planPlayStoreListing(
  settings: LaunchSettings,
  storeAccess: StoreAccess,
): Promise<SurfacePlan | null> {
  const androidApp = settings.android;
  const hasNoAndroidApp = androidApp == null;

  if (hasNoAndroidApp) {
    return null;
  }

  const storeListing = androidApp.listing;
  const hasNoStoreListing = storeListing == null;

  if (hasNoStoreListing) {
    return null;
  }

  const packageName = androidApp.packageName;
  const client = await storeAccess.getPlayStoreListingClient(packageName);
  // A read-only edit: it is never committed and Play discards it.
  const liveListings = await listLiveListings(client, packageName);
  const plannedListings = Object.entries(storeListing);
  const changes = plannedListings.flatMap(function listLanguageChanges([language, plannedListing]) {
    return listPlayListingChanges(language, plannedListing, liveListings.get(language));
  });

  async function applyChanges(): Promise<void> {
    const edit = await client.edits.insert({ packageName });
    const editId = requireEditId(edit);
    const editableListings = await listListingsInEdit(client, packageName, editId);

    for (const [language, plannedListing] of plannedListings) {
      const liveListing = editableListings.get(language);
      const languageChanges = listPlayListingChanges(language, plannedListing, liveListing);
      const hasNoLanguageChanges = languageChanges.length == 0;

      if (hasNoLanguageChanges) {
        continue;
      }

      // biome-ignore lint/performance/noAwaitInLoops: one edit takes listing updates in order.
      await client.edits.listings.update({
        packageName,
        editId,
        language,
        requestBody: { ...liveListing, ...plannedListing, language },
      });
    }

    await client.edits.validate({ packageName, editId });
    await client.edits.commit({
      packageName,
      editId,
      changesInReviewBehavior: 'ERROR_IF_IN_REVIEW',
    });
  }

  return {
    surface: playStoreListingSurface.name,
    store: 'google',
    changes,
    manualBlockers: [],
    applyChanges,
  };
}

async function listLiveListings(
  client: PlayStoreListingClient,
  packageName: string,
): Promise<Map<string, StoreListing>> {
  const edit = await client.edits.insert({ packageName });
  const editId = requireEditId(edit);

  return listListingsInEdit(client, packageName, editId);
}

async function listListingsInEdit(
  client: PlayStoreListingClient,
  packageName: string,
  editId: string,
): Promise<Map<string, StoreListing>> {
  const listingsReply = await client.edits.listings.list({ packageName, editId });
  const listingsByLanguage = new Map<string, StoreListing>();

  for (const listing of listingsReply.data.listings ?? []) {
    const language = listing.language;
    const hasLanguage = language != null;

    if (hasLanguage) {
      listingsByLanguage.set(language, listing);
    }
  }

  return listingsByLanguage;
}

function listPlayListingChanges(
  language: string,
  plannedListing: PlayListing,
  liveListing: StoreListing | undefined,
): StoreChange[] {
  return PLAY_LISTING_FIELDS.flatMap(function listFieldChange(field) {
    const planned = plannedListing[field];
    const live = liveListing?.[field] ?? null;
    const isUnchanged = planned == null || live == planned;

    if (isUnchanged) {
      return [];
    }

    return [{ field: `${language}.${field}`, live, planned }];
  });
}
