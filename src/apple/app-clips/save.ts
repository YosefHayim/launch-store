import { pickAttribute, pickCreatedResource, type AppleResource } from '#src/apple/documents';
import type { AppleRequestClient } from '#src/apple/client';
import type { AppClipWrite } from '#src/apple/app-clips/changes';

/**
 * Creates the default experience when the version has none, or updates its action, then saves
 * each locale.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-appclipdefaultexperiences
 * @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-appclipdefaultexperiences-_id_
 */
export async function saveAppClipExperience(
  client: AppleRequestClient,
  appClipWrite: AppClipWrite,
): Promise<void> {
  const { plannedAppClip, liveExperience } = appClipWrite;
  const liveExperienceResource = liveExperience.experience;
  const plannedAction = plannedAppClip.action;
  let experienceId: string;

  if (liveExperienceResource != null) {
    experienceId = liveExperienceResource.id;
    const isActionChanged =
      plannedAction != null && plannedAction != pickAttribute(liveExperienceResource, 'action');

    if (isActionChanged) {
      await client.request('PATCH', `/appClipDefaultExperiences/${experienceId}`, {
        data: {
          type: 'appClipDefaultExperiences',
          id: experienceId,
          attributes: { action: plannedAction },
        },
      });
    }
  } else {
    const createdDocument = await client.request('POST', '/appClipDefaultExperiences', {
      data: {
        type: 'appClipDefaultExperiences',
        attributes: { action: plannedAction ?? null },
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

  for (const [locale, plannedLocalization] of Object.entries(plannedAppClip.localizations)) {
    // biome-ignore lint/performance/noAwaitInLoops: one locale at a time keeps a failure easy to trace.
    await saveExperienceLocalization({
      client,
      experienceId,
      locale,
      localizationWrite: {
        subtitle: plannedLocalization.subtitle,
        liveLocalization: liveExperience.localizations.get(locale) ?? null,
      },
    });
  }
}

interface SaveExperienceLocalizationOptions {
  client: AppleRequestClient;
  experienceId: string;
  locale: string;
  localizationWrite: { subtitle: string; liveLocalization: AppleResource | null };
}

/**
 * Creates a missing localization or updates a changed subtitle.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-appclipdefaultexperiencelocalizations
 * @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-appclipdefaultexperiencelocalizations-_id_
 */
async function saveExperienceLocalization({
  client,
  experienceId,
  locale,
  localizationWrite,
}: SaveExperienceLocalizationOptions): Promise<void> {
  const { subtitle, liveLocalization } = localizationWrite;

  if (liveLocalization != null) {
    if (subtitle != pickAttribute(liveLocalization, 'subtitle')) {
      await client.request(
        'PATCH',
        `/appClipDefaultExperienceLocalizations/${liveLocalization.id}`,
        {
          data: {
            type: 'appClipDefaultExperienceLocalizations',
            id: liveLocalization.id,
            attributes: { subtitle },
          },
        },
      );
    }

    return;
  }

  await client.request('POST', '/appClipDefaultExperienceLocalizations', {
    data: {
      type: 'appClipDefaultExperienceLocalizations',
      attributes: { locale, subtitle },
      relationships: {
        appClipDefaultExperience: {
          data: { type: 'appClipDefaultExperiences', id: experienceId },
        },
      },
    },
  });
}
