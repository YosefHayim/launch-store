// Google Play testers that launch keeps in line with launch.config.ts: per testing
// track, the Google Groups whose members may test. The list is the full set, so a
// group left out of launch.config.ts is removed from the track.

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
import { requireStringLists } from '#src/unknown-fields';

const PLAY_TESTERS_LABEL = 'android.testers';

/** Google Group emails per Play testing track, such as internal or alpha. */
export type PlayTesters = Record<string, string[]>;

type TrackTesters = androidpublisher_v3.Schema$Testers;

export interface PlayTestersClient {
  edits: Pick<PlayEditClient['edits'], 'insert' | 'validate' | 'commit'> & {
    testers: {
      /** @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits.testers/get */
      get(testersLookup: {
        packageName: string;
        editId: string;
        track: string;
      }): Promise<{ data: TrackTesters }>;

      /** @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits.testers/update */
      update(testersUpdate: {
        packageName: string;
        editId: string;
        track: string;
        requestBody: TrackTesters;
      }): Promise<unknown>;
    };
  };
}

export function parsePlayTesters(candidate: unknown): PlayTesters | null {
  const isMissing = candidate == null;

  if (isMissing) {
    return null;
  }

  return requireStringLists(candidate, PLAY_TESTERS_LABEL);
}

export function createPlayTestersClient(serviceAccountKey: string): PlayTestersClient {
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
      testers: {
        async get(testersLookup) {
          const testersReply = await client.edits.testers.get(testersLookup);

          return { data: testersReply.data };
        },
        async update(testersUpdate) {
          await client.edits.testers.update(testersUpdate);
        },
      },
    },
  };
}

export const playTestersSurface: StoreSurface = {
  name: 'testers',
  store: 'google',
  planChanges: planPlayTesters,
};

async function planPlayTesters(
  settings: LaunchSettings,
  storeAccess: StoreAccess,
): Promise<SurfacePlan | null> {
  const androidApp = settings.android;
  const hasNoAndroidApp = androidApp == null;

  if (hasNoAndroidApp) {
    return null;
  }

  const playTesters = androidApp.testers;
  const hasNoPlayTesters = playTesters == null;

  if (hasNoPlayTesters) {
    return null;
  }

  const packageName = androidApp.packageName;
  const client = await storeAccess.getPlayTestersClient(packageName);
  // A read-only edit: it is never committed and Play discards it.
  const readEdit = await client.edits.insert({ packageName });
  const readEditId = requireEditId(readEdit);
  const plannedTracks = Object.entries(playTesters);
  const trackChanges = await Promise.all(
    plannedTracks.map(async function findTrackChange([track, plannedGroups]) {
      const liveTesters = await client.edits.testers.get({
        packageName,
        editId: readEditId,
        track,
      });

      return createTrackChange(track, liveTesters.data.googleGroups ?? [], plannedGroups);
    }),
  );
  const changes = trackChanges.filter(function isTrackChanged(trackChange) {
    return trackChange.live != trackChange.planned;
  });

  async function applyChanges(): Promise<void> {
    const edit = await client.edits.insert({ packageName });
    const editId = requireEditId(edit);

    const changedTracks = new Set(
      changes.map(function pickTrack(trackChange) {
        return trackChange.field;
      }),
    );

    for (const [track, googleGroups] of plannedTracks) {
      const isTrackChanged = changedTracks.has(track);

      if (!isTrackChanged) {
        continue;
      }

      // biome-ignore lint/performance/noAwaitInLoops: Play edits take one change at a time.
      await client.edits.testers.update({
        packageName,
        editId,
        track,
        requestBody: { googleGroups },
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
    surface: playTestersSurface.name,
    store: playTestersSurface.store,
    changes,
    manualBlockers: [],
    applyChanges,
  };
}

/** Compares the groups as sorted lists, so their order in launch.config.ts does not matter. */
function createTrackChange(
  track: string,
  liveGroups: string[],
  plannedGroups: string[],
): StoreChange {
  const liveList = [...liveGroups].sort().join(', ');
  const plannedList = [...plannedGroups].sort().join(', ');
  const hasNoLiveGroups = liveList.length == 0;

  if (hasNoLiveGroups) {
    return { field: track, live: null, planned: plannedList };
  }

  return { field: track, live: liveList, planned: plannedList };
}
