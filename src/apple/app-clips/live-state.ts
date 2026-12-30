import {
  type AppleRequestClient,
  isMissingResource,
  listAllAppleResources,
} from '#src/apple/client';
import {
  pickAttribute,
  pickResources,
  pickSingleResource,
  type AppleResource,
} from '#src/apple/documents';

/** What App Store Connect has now for the version's default App Clip experience. */
export interface LiveAppClipExperience {
  experience: AppleResource | null;
  localizations: Map<string, AppleResource>;
}

/**
 * The App Clip of the app. Apple creates it when a build that contains it is uploaded.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-appclips
 */
export async function findAppClip(
  client: AppleRequestClient,
  appId: string,
): Promise<AppleResource> {
  const appClipsDocument = await client.request(
    'GET',
    `/apps/${appId}/appClips?fields[appClips]=bundleId&limit=1`,
  );
  const [appClip] = pickResources(appClipsDocument);

  if (appClip == null) {
    throw new Error(
      'App Store Connect has no App Clip for this app. Upload a build that contains the App Clip first, then run sync again.',
    );
  }

  return appClip;
}

/**
 * The version's default App Clip experience and its localizations, or an empty one when the
 * version has none yet.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-appstoreversions-_id_-appclipdefaultexperience
 */
export async function getLiveAppClipExperience(
  client: AppleRequestClient,
  versionId: string,
): Promise<LiveAppClipExperience> {
  const experience = await findVersionExperience(client, versionId);

  if (experience == null) {
    return { experience: null, localizations: new Map() };
  }

  const localizations = await listExperienceLocalizations(client, experience.id);

  return { experience, localizations };
}

/** The version's default App Clip experience, or null when Apple has none for it. */
async function findVersionExperience(
  client: AppleRequestClient,
  versionId: string,
): Promise<AppleResource | null> {
  try {
    const experienceDocument = await client.request(
      'GET',
      `/appStoreVersions/${versionId}/appClipDefaultExperience?fields[appClipDefaultExperiences]=action`,
    );

    return pickSingleResource(experienceDocument);
  } catch (error) {
    if (isMissingResource(error)) {
      return null;
    }

    throw error;
  }
}

/**
 * The localizations of one default experience, keyed by locale.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-appclipdefaultexperiences-_id_-appclipdefaultexperiencelocalizations
 */
async function listExperienceLocalizations(
  client: AppleRequestClient,
  experienceId: string,
): Promise<Map<string, AppleResource>> {
  const listedLocalizations = await listAllAppleResources(
    client,
    `/appClipDefaultExperiences/${experienceId}/appClipDefaultExperienceLocalizations?fields[appClipDefaultExperienceLocalizations]=locale,subtitle&limit=50`,
  );
  const liveLocalizations = new Map<string, AppleResource>();

  for (const liveLocalization of listedLocalizations) {
    const locale = pickAttribute(liveLocalization, 'locale');

    if (locale != null) {
      liveLocalizations.set(locale, liveLocalization);
    }
  }

  return liveLocalizations;
}
