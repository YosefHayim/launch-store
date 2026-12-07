// Apple Pay merchant IDs and Wallet pass type IDs that launch keeps in line with
// ios.walletIds in launch.config.ts. Each identifier maps to its description in
// Certificates, Identifiers & Profiles. launch creates missing IDs and renames
// changed ones; it never deletes an ID, since passes and payments may still use it.

import { pickResources, type AppleReleaseClient, type AppleResource } from '#src/apple/client';
import type { LaunchSettings } from '#src/settings/launch-settings';
import type {
  CapturedStoreSettings,
  StoreAccess,
  StoreChange,
  StoreSurface,
  SurfacePlan,
} from '#src/store-sync/store-surface';
import { requireFields, requireKnownFields, requireString } from '#src/unknown-fields';

const APPLE_WALLET_IDS_LABEL = 'ios.walletIds';

/** The two kinds of Wallet ID, named as App Store Connect names their resource types. */
const WALLET_ID_KINDS = ['merchantIds', 'passTypeIds'] as const;

type WalletIdKind = (typeof WALLET_ID_KINDS)[number];

/** Each identifier, such as merchant.com.demo.app, with its description. */
export type WalletIdNames = Record<string, string>;

/** Apple Pay merchant IDs and Wallet pass type IDs, each keyed by identifier. */
export interface AppleWalletIds {
  merchantIds?: WalletIdNames;
  passTypeIds?: WalletIdNames;
}

/** One planned write: a missing ID to create, or a live ID to rename. */
interface WalletIdWrite {
  kind: WalletIdKind;
  identifier: string;
  plannedName: string;
  liveId: string | null;
}

export function parseAppleWalletIds(candidate: unknown): AppleWalletIds | null {
  const isMissing = candidate == null;

  if (isMissing) {
    return null;
  }

  const fields = requireKnownFields(candidate, WALLET_ID_KINDS, APPLE_WALLET_IDS_LABEL);
  const walletIds: AppleWalletIds = {};

  for (const kind of WALLET_ID_KINDS) {
    const kindCandidate = fields[kind];
    const hasKind = kindCandidate != null;

    if (hasKind) {
      walletIds[kind] = parseWalletIdNames(kindCandidate, `${APPLE_WALLET_IDS_LABEL}.${kind}`);
    }
  }

  return walletIds;
}

function parseWalletIdNames(candidate: unknown, label: string): WalletIdNames {
  const fields = requireFields(candidate, label);
  const walletIdNames: WalletIdNames = {};

  for (const identifier of Object.keys(fields)) {
    walletIdNames[identifier] = requireString(fields, identifier, `${label}.${identifier}`);
  }

  return walletIdNames;
}

export const appleWalletIdsSurface: StoreSurface = {
  name: 'wallet IDs',
  store: 'apple',
  planChanges: planAppleWalletIds,
  captureLiveSettings: captureAppleWalletIds,
};

async function planAppleWalletIds(
  settings: LaunchSettings,
  storeAccess: StoreAccess,
): Promise<SurfacePlan | null> {
  const plannedWalletIds = settings.ios?.walletIds;
  const hasNoPlannedWalletIds = plannedWalletIds == null;

  if (hasNoPlannedWalletIds) {
    return null;
  }

  const client = await storeAccess.getAppleClient();
  const changes: StoreChange[] = [];
  const walletIdWrites: WalletIdWrite[] = [];

  for (const kind of WALLET_ID_KINDS) {
    const plannedNames = plannedWalletIds[kind];
    const hasNoPlannedNames = plannedNames == null;

    if (hasNoPlannedNames) {
      continue;
    }

    // biome-ignore lint/performance/noAwaitInLoops: two small reads; one kind at a time keeps a failure easy to trace.
    const liveWalletIds = await listWalletIds(client, kind, Object.keys(plannedNames));

    for (const [identifier, plannedName] of Object.entries(plannedNames)) {
      const liveWalletId = liveWalletIds.get(identifier) ?? null;
      let liveName: string | null = null;
      let liveId: string | null = null;
      const hasLiveWalletId = liveWalletId != null;

      if (hasLiveWalletId) {
        liveName = pickWalletIdName(liveWalletId);
        liveId = liveWalletId.id;
      }

      const isChanged = liveName != plannedName;

      if (isChanged) {
        changes.push({ field: `${kind}.${identifier}`, live: liveName, planned: plannedName });
        walletIdWrites.push({ kind, identifier, plannedName, liveId });
      }
    }
  }

  async function applyChanges(): Promise<void> {
    for (const walletIdWrite of walletIdWrites) {
      // biome-ignore lint/performance/noAwaitInLoops: one ID at a time keeps a failure easy to trace.
      await saveWalletId(client, walletIdWrite);
    }
  }

  return {
    surface: appleWalletIdsSurface.name,
    store: appleWalletIdsSurface.store,
    changes,
    manualBlockers: [],
    applyChanges,
  };
}

/** Reads the live description of each configured ID that exists. */
async function captureAppleWalletIds(
  settings: LaunchSettings,
  storeAccess: StoreAccess,
): Promise<CapturedStoreSettings> {
  const plannedWalletIds = settings.ios?.walletIds;
  const hasNoPlannedWalletIds = plannedWalletIds == null;

  if (hasNoPlannedWalletIds) {
    throw new Error('launch.config.ts has no ios.walletIds, so there are no Wallet IDs to save.');
  }

  const client = await storeAccess.getAppleClient();
  const walletIds: AppleWalletIds = {};

  for (const kind of WALLET_ID_KINDS) {
    const plannedNames = plannedWalletIds[kind];
    const hasNoPlannedNames = plannedNames == null;

    if (hasNoPlannedNames) {
      continue;
    }

    // biome-ignore lint/performance/noAwaitInLoops: two small reads; one kind at a time keeps a failure easy to trace.
    const liveWalletIds = await listWalletIds(client, kind, Object.keys(plannedNames));
    const liveNames: WalletIdNames = {};

    for (const [identifier, liveWalletId] of liveWalletIds) {
      const liveName = pickWalletIdName(liveWalletId);
      const hasLiveName = liveName != null;

      if (hasLiveName) {
        liveNames[identifier] = liveName;
      }
    }

    walletIds[kind] = liveNames;
  }

  return { ios: { walletIds } };
}

function pickWalletIdName(walletId: AppleResource): string | null {
  const liveName = walletId.attributes?.['name'];
  const hasLiveName = typeof liveName == 'string';

  if (hasLiveName) {
    return liveName;
  }

  return null;
}

/**
 * The live IDs of one kind among the given identifiers, keyed by identifier.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-merchantids
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-passtypeids
 */
async function listWalletIds(
  client: AppleReleaseClient,
  kind: WalletIdKind,
  identifiers: readonly string[],
): Promise<Map<string, AppleResource>> {
  const liveWalletIds = new Map<string, AppleResource>();
  const hasNoIdentifiers = identifiers.length == 0;

  if (hasNoIdentifiers) {
    return liveWalletIds;
  }

  const walletIdsDocument = await client.request(
    'GET',
    `/${kind}?filter[identifier]=${identifiers.join(',')}&fields[${kind}]=name,identifier&limit=200`,
  );

  for (const walletId of pickResources(walletIdsDocument)) {
    const liveIdentifier = walletId.attributes?.['identifier'];
    // The filter is Apple's to define, so keep only exact identifiers.
    const isConfiguredIdentifier =
      typeof liveIdentifier == 'string' && identifiers.includes(liveIdentifier);

    if (isConfiguredIdentifier) {
      liveWalletIds.set(liveIdentifier, walletId);
    }
  }

  return liveWalletIds;
}

/**
 * Creates a missing ID, or renames a live one. Apple allows only the name to change.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-merchantids
 * @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-merchantids-_id_
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-passtypeids
 * @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-passtypeids-_id_
 */
async function saveWalletId(
  client: AppleReleaseClient,
  walletIdWrite: WalletIdWrite,
): Promise<void> {
  const { kind, identifier, plannedName, liveId } = walletIdWrite;
  const hasLiveId = liveId != null;

  if (hasLiveId) {
    await client.request('PATCH', `/${kind}/${liveId}`, {
      data: { type: kind, id: liveId, attributes: { name: plannedName } },
    });

    return;
  }

  await client.request('POST', `/${kind}`, {
    data: { type: kind, attributes: { name: plannedName, identifier } },
  });
}
