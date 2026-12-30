import { pickFields, pickString, requireFields } from '#src/unknown-fields';
import {
  type PlayEditClient,
  type PlayTrackStatus,
  requireEditId,
  type PlayRelease,
  type PlayReleaseNotes,
} from '#src/google-play/client';

/** upload always lands a new bundle here first; submit promotes it to the configured track. */
export const PLAY_INTERNAL_TRACK = 'internal';

/**
 * @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits/insert
 * @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits.tracks/get
 */
export async function getPlayTrack(
  client: PlayEditClient,
  packageName: string,
  track: string,
): Promise<PlayTrackStatus> {
  // A read opens an edit but never validates, commits, or publishes it.
  const edit = await client.edits.insert({ packageName });

  return getTrackInEdit({ client, packageName, editId: requireEditId(edit), track });
}

/**
 * Every track of the app with its releases, the release history Play keeps.
 *
 * @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits/insert
 * @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits.tracks/list
 */
export async function listPlayTracks(
  client: PlayEditClient,
  packageName: string,
): Promise<PlayTrackStatus[]> {
  // A read opens an edit but never validates, commits, or publishes it.
  const edit = await client.edits.insert({ packageName });

  return listTracksInEdit(client, { packageName, editId: requireEditId(edit) });
}

export async function listTracksInEdit(
  client: PlayEditClient,
  playEdit: { packageName: string; editId: string },
): Promise<PlayTrackStatus[]> {
  const tracksReply = await client.edits.tracks.list(playEdit);
  const fields = requireFields(tracksReply.data, 'Play track list');
  const listedTracks = fields['tracks'];

  if (!Array.isArray(listedTracks)) {
    return [];
  }

  return listedTracks.map(function parseListedTrack(listedTrack: unknown) {
    const trackFields = requireFields(listedTrack, 'Play track');

    return {
      track: pickString(trackFields, 'track') ?? 'unknown',
      releases: parsePlayReleases(trackFields['releases']),
    };
  });
}

/**
 * The highest version code Play has for the app: every uploaded bundle, and every
 * version code on any track (which also covers older APK releases).
 * Returns null for an app with nothing uploaded yet.
 *
 * @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits/insert
 * @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits.bundles/list
 * @see https://developers.google.com/android-publisher/api-ref/rest/v3/edits.tracks/list
 */
export async function findHighestPlayVersionCode(
  client: PlayEditClient,
  packageName: string,
): Promise<number | null> {
  // A read opens an edit but never validates, commits, or publishes it.
  const edit = await client.edits.insert({ packageName });
  const editId = requireEditId(edit);
  const bundlesReply = await client.edits.bundles.list({ packageName, editId });
  const tracksReply = await client.edits.tracks.list({ packageName, editId });
  const versionCodes = [
    ...listBundleVersionCodes(bundlesReply.data),
    ...listTrackVersionCodes(tracksReply.data),
  ];

  if (versionCodes.length == 0) {
    return null;
  }

  return Math.max(...versionCodes);
}

function listBundleVersionCodes(bundlesDocument: unknown): number[] {
  const bundles = requireFields(bundlesDocument, 'Play bundle list')['bundles'];

  if (!Array.isArray(bundles)) {
    return [];
  }

  const versionCodes: number[] = [];

  for (const bundle of bundles) {
    const versionCode = requireFields(bundle, 'Play bundle')['versionCode'];

    if (Number.isInteger(versionCode)) {
      versionCodes.push(Number(versionCode));
    }
  }

  return versionCodes;
}

function listTrackVersionCodes(tracksDocument: unknown): number[] {
  const tracks = requireFields(tracksDocument, 'Play track list')['tracks'];

  if (!Array.isArray(tracks)) {
    return [];
  }

  return tracks.flatMap(function listReleasedVersionCodes(listedTrack: unknown) {
    const releases = parsePlayReleases(requireFields(listedTrack, 'Play track')['releases']);

    return releases.flatMap(function listWholeVersionCodes(release) {
      return release.versionCodes.map(Number).filter(Number.isInteger);
    });
  });
}

interface GetTrackInEditOptions {
  client: PlayEditClient;
  packageName: string;
  editId: string;
  track: string;
}

export async function getTrackInEdit({
  client,
  packageName,
  editId,
  track,
}: GetTrackInEditOptions): Promise<PlayTrackStatus> {
  const trackReply = await client.edits.tracks.get({ packageName, editId, track });
  const fields = requireFields(trackReply.data, 'Play track');

  return {
    track: pickString(fields, 'track') ?? track,
    releases: parsePlayReleases(fields['releases']),
  };
}

function parsePlayReleases(candidate: unknown): PlayRelease[] {
  if (!Array.isArray(candidate)) {
    return [];
  }

  return candidate.map(parsePlayRelease);
}

/** Leaves no release out: a rollout change writes this whole list back to Play. */
function parsePlayRelease(candidate: unknown): PlayRelease {
  const fields = requireFields(candidate, 'Play release');
  const release: PlayRelease = {
    status: pickString(fields, 'status') ?? 'statusUnspecified',
    versionCodes: listTextEntries(fields['versionCodes']),
  };
  const releaseName = pickString(fields, 'name');

  if (releaseName != null) {
    release.name = releaseName;
  }

  const updatePriority = fields['inAppUpdatePriority'];

  if (typeof updatePriority == 'number') {
    release.inAppUpdatePriority = updatePriority;
  }

  const countryTargeting = pickFields(fields['countryTargeting']);

  if (countryTargeting != null) {
    release.countryTargeting = {
      countries: listTextEntries(countryTargeting['countries']),
      includeRestOfWorld: countryTargeting['includeRestOfWorld'] == true,
    };
  }

  const fraction = fields['userFraction'];
  const isStagedFraction = typeof fraction == 'number' && fraction > 0 && fraction < 1;

  if (isStagedFraction) {
    release.userFraction = fraction;
  }

  const releaseNotes = fields['releaseNotes'];

  if (Array.isArray(releaseNotes)) {
    release.releaseNotes = parsePlayReleaseNotes(releaseNotes);
  }

  return release;
}

/** Version codes or country codes. Play leaves the list out when it is empty. */
function listTextEntries(candidates: unknown): string[] {
  if (!Array.isArray(candidates)) {
    return [];
  }

  return candidates.filter(function isTextEntry(candidate: unknown) {
    return typeof candidate == 'string' && candidate.length > 0;
  });
}

function parsePlayReleaseNotes(candidates: readonly unknown[]): PlayReleaseNotes[] {
  const notes: PlayReleaseNotes[] = [];

  for (const candidate of candidates) {
    const fields = requireFields(candidate, 'Play release note');
    const language = pickString(fields, 'language');
    const releaseNote = pickString(fields, 'text');
    const hasLanguageAndNote = language != null && releaseNote != null;

    if (hasLanguageAndNote) {
      notes.push({ language, text: releaseNote });
    }
  }

  return notes;
}
