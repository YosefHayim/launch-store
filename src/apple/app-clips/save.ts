import { pickCreatedResource, type AppleResource } from '#src/apple/connection/documents';
import type { AppleRequestClient } from '#src/apple/connection/client';
import type { AppClipChanges } from '#src/apple/app-clips/changes';
import { saveAppleLocalization } from '#src/apple/connection/localizations';

/** Where the App Clip card is written: the App Clip and the version it is released with. */
interface AppClipWrite {
  appClipId: string;
  versionId: string;
  liveExperience: AppleResource | null;
  appClipChanges: AppClipChanges;
}

/**
 * Creates the default experience when the version has none, or updates its action, then saves
 * each changed subtitle.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-appclipdefaultexperiences
 * @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-appclipdefaultexperiences-_id_
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-appclipdefaultexperiencelocalizations
 * @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-appclipdefaultexperiencelocalizations-_id_
 */
export async function saveAppClipExperience(
  client: AppleRequestClient,
  appClipWrite: AppClipWrite,
): Promise<void> {
  const { liveExperience } = appClipWrite;
  const { changedAction, changedSubtitles } = appClipWrite.appClipChanges;
  let experienceId: string;

  if (liveExperience != null) {
    experienceId = liveExperience.id;

    if (changedAction != null) {
      await client.request('PATCH', `/appClipDefaultExperiences/${experienceId}`, {
        data: {
          type: 'appClipDefaultExperiences',
          id: experienceId,
          attributes: { action: changedAction },
        },
      });
    }
  } else {
    const createdDocument = await client.request('POST', '/appClipDefaultExperiences', {
      data: {
        type: 'appClipDefaultExperiences',
        attributes: { action: changedAction },
        relationships: {
          appClip: { data: { type: 'appClips', id: appClipWrite.appClipId } },
          releaseWithAppStoreVersion: {
            data: { type: 'appStoreVersions', id: appClipWrite.versionId },
          },
        },
      },
    });
    experienceId = pickCreatedResource(createdDocument).id;
  }

  for (const changedSubtitle of changedSubtitles) {
    // biome-ignore lint/performance/noAwaitInLoops: one locale at a time keeps a failure easy to trace.
    await saveAppleLocalization(client, {
      type: 'appClipDefaultExperienceLocalizations',
      locale: changedSubtitle.locale,
      liveLocalization: changedSubtitle.liveLocalization,
      attributes: { subtitle: changedSubtitle.subtitle },
      parent: {
        relationshipName: 'appClipDefaultExperience',
        type: 'appClipDefaultExperiences',
        id: experienceId,
      },
    });
  }
}
