// The default App Clip experience that launch keeps in line with ios.appClip in launch.config.ts.
// Apple creates the App Clip when a build that contains it is uploaded. launch sets the card's
// action and its subtitle per locale on the default experience of the version being released,
// and creates that experience when the version has none. It changes them only while the version
// is being prepared or was rejected. launch never deletes anything, and the header image,
// advanced experiences, and the App Clip review details stay in App Store Connect.

import {
  isMissingResource,
  pickAttribute,
  pickCreatedResource,
  pickResources,
  pickSingleResource,
  type AppleReleaseClient,
  type AppleResource,
} from '#src/apple/client';
import type { LaunchSettings } from '#src/settings/launch-settings';
import type {
  StoreAccess,
  StoreChange,
  StoreSurface,
  SurfacePlan,
} from '#src/store-sync/store-surface';
import {
  isAllowedChoice,
  requireChoice,
  requireFields,
  requireKnownFields,
  requireString,
} from '#src/unknown-fields';

const APPLE_APP_CLIP_LABEL = 'ios.appClip';

const APP_CLIP_FIELDS = ['action', 'localizations'] as const;

const APP_CLIP_LOCALIZATION_FIELDS = ['subtitle'] as const;

/**
 * The button text on the App Clip card.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/appclipaction
 */
const APP_CLIP_ACTIONS = ['OPEN', 'VIEW', 'PLAY'] as const;

/**
 * The version states in which the App Clip card can still change.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/appstoreversionstate
 */
const EDITABLE_VERSION_STATES = [
  'PREPARE_FOR_SUBMISSION',
  'DEVELOPER_REJECTED',
  'REJECTED',
  'METADATA_REJECTED',
  'INVALID_BINARY',
] as const;

export type AppClipAction = (typeof APP_CLIP_ACTIONS)[number];

/** The App Clip card text in one locale. */
export interface AppClipLocalization {
  subtitle: string;
}

/** Each locale, such as en-US, with its App Clip card text. */
export type AppClipLocalizations = Record<string, AppClipLocalization>;

export interface AppleAppClip {
  action?: AppClipAction;
  localizations: AppClipLocalizations;
}

/** What App Store Connect has now for the version's default App Clip experience. */
interface LiveAppClipExperience {
  experience: AppleResource | null;
  localizations: Map<string, AppleResource>;
}

/** Where the App Clip card is written: the App Clip and the version it is released with. */
interface AppClipWrite {
  appClipId: string;
  versionId: string;
  plannedAppClip: AppleAppClip;
  liveExperience: LiveAppClipExperience;
}

export function parseAppleAppClip(candidate: unknown): AppleAppClip | null {
  const isMissing = candidate == null;

  if (isMissing) {
    return null;
  }

  const fields = requireKnownFields(candidate, APP_CLIP_FIELDS, APPLE_APP_CLIP_LABEL);
  const appClip: AppleAppClip = {
    localizations: parseLocalizations(
      fields['localizations'],
      `${APPLE_APP_CLIP_LABEL}.localizations`,
    ),
  };
  const hasAction = fields['action'] != null;

  if (hasAction) {
    appClip.action = requireChoice(
      fields['action'],
      APP_CLIP_ACTIONS,
      `${APPLE_APP_CLIP_LABEL}.action`,
    );
  }

  return appClip;
}

function parseLocalizations(candidate: unknown, label: string): AppClipLocalizations {
  const fields = requireFields(candidate, label);
  const localizations: AppClipLocalizations = {};

  for (const [locale, localizationCandidate] of Object.entries(fields)) {
    const localeLabel = `${label}.${locale}`;
    const localizationFields = requireKnownFields(
      localizationCandidate,
      APP_CLIP_LOCALIZATION_FIELDS,
      localeLabel,
    );

    localizations[locale] = {
      subtitle: requireString(localizationFields, 'subtitle', `${localeLabel}.subtitle`),
    };
  }

  const hasNoLocales = Object.keys(localizations).length == 0;

  if (hasNoLocales) {
    throw new Error(`${label} must have at least one locale.`);
  }

  return localizations;
}

export const appleAppClipSurface: StoreSurface = {
  name: 'App Clip',
  store: 'apple',
  planChanges: planAppleAppClip,
};

async function planAppleAppClip(
  settings: LaunchSettings,
  storeAccess: StoreAccess,
): Promise<SurfacePlan | null> {
  const iosApp = settings.ios;
  const plannedAppClip = iosApp?.appClip;
  const hasNoPlannedAppClip = iosApp == null || plannedAppClip == null;

  if (hasNoPlannedAppClip) {
    return null;
  }

  const client = await storeAccess.getAppleClient();
  const app = await client.findApp(iosApp.bundleId);
  const [appClip, editableVersion] = await Promise.all([
    findAppClip(client, app.id),
    client.findEditableVersion(app.id, iosApp.version),
  ]);
  const hasNoEditableVersion = editableVersion == null;

  if (hasNoEditableVersion) {
    throw new Error(
      `App Store Connect has no version ${iosApp.version} to attach the App Clip card to. Create the version in App Store Connect or run launch submit, then run sync again.`,
    );
  }

  const liveExperience = await getLiveAppClipExperience(client, editableVersion.id);
  const changes = listAppClipChanges(plannedAppClip, liveExperience);
  const hasChanges = changes.length > 0;
  const versionStatus = pickAttribute(editableVersion, 'appStoreState');
  const isLockedVersion = hasChanges && !isAllowedChoice(versionStatus, EDITABLE_VERSION_STATES);

  if (isLockedVersion) {
    throw new Error(
      `The App Clip card can change only while the version is being prepared or was rejected; version ${String(pickAttribute(editableVersion, 'versionString'))} is ${String(versionStatus)}. Create a new version, then run sync again.`,
    );
  }

  const appClipWrite: AppClipWrite = {
    appClipId: appClip.id,
    versionId: editableVersion.id,
    plannedAppClip,
    liveExperience,
  };

  async function applyChanges(): Promise<void> {
    await saveAppClipExperience(client, appClipWrite);
  }

  return {
    surface: appleAppClipSurface.name,
    store: appleAppClipSurface.store,
    changes,
    manualBlockers: [],
    applyChanges,
  };
}

function listAppClipChanges(
  plannedAppClip: AppleAppClip,
  liveExperience: LiveAppClipExperience,
): StoreChange[] {
  const changes: StoreChange[] = [];
  const plannedAction = plannedAppClip.action ?? null;
  const liveAction = pickAttribute(liveExperience.experience, 'action');
  // A field left out of the settings file keeps its store value.
  const isActionChanged = plannedAction != null && plannedAction != liveAction;

  if (isActionChanged) {
    changes.push({ field: 'action', live: liveAction, planned: plannedAction });
  }

  for (const [locale, plannedLocalization] of Object.entries(plannedAppClip.localizations)) {
    const planned = plannedLocalization.subtitle;
    const live = pickAttribute(liveExperience.localizations.get(locale), 'subtitle');
    const isChanged = planned != live;

    if (isChanged) {
      changes.push({ field: `localizations.${locale}.subtitle`, live, planned });
    }
  }

  return changes;
}

/**
 * The App Clip of the app. Apple creates it when a build that contains it is uploaded.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-appclips
 */
async function findAppClip(client: AppleReleaseClient, appId: string): Promise<AppleResource> {
  const appClipsDocument = await client.request(
    'GET',
    `/apps/${appId}/appClips?fields[appClips]=bundleId&limit=1`,
  );
  const [appClip] = pickResources(appClipsDocument);
  const hasNoAppClip = appClip == null;

  if (hasNoAppClip) {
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
async function getLiveAppClipExperience(
  client: AppleReleaseClient,
  versionId: string,
): Promise<LiveAppClipExperience> {
  const experience = await findVersionExperience(client, versionId);
  const hasNoExperience = experience == null;

  if (hasNoExperience) {
    return { experience: null, localizations: new Map() };
  }

  const localizations = await listExperienceLocalizations(client, experience.id);

  return { experience, localizations };
}

/** The version's default App Clip experience, or null when Apple has none for it. */
async function findVersionExperience(
  client: AppleReleaseClient,
  versionId: string,
): Promise<AppleResource | null> {
  try {
    const experienceDocument = await client.request(
      'GET',
      `/appStoreVersions/${versionId}/appClipDefaultExperience?fields[appClipDefaultExperiences]=action`,
    );

    return pickSingleResource(experienceDocument);
  } catch (error) {
    const isMissing = isMissingResource(error);

    if (isMissing) {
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
  client: AppleReleaseClient,
  experienceId: string,
): Promise<Map<string, AppleResource>> {
  const localizationsDocument = await client.request(
    'GET',
    `/appClipDefaultExperiences/${experienceId}/appClipDefaultExperienceLocalizations?fields[appClipDefaultExperienceLocalizations]=locale,subtitle&limit=50`,
  );
  const liveLocalizations = new Map<string, AppleResource>();

  for (const liveLocalization of pickResources(localizationsDocument)) {
    const locale = pickAttribute(liveLocalization, 'locale');
    const hasLocale = locale != null;

    if (hasLocale) {
      liveLocalizations.set(locale, liveLocalization);
    }
  }

  return liveLocalizations;
}

/**
 * Creates the default experience when the version has none, or updates its action, then saves
 * each locale.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-appclipdefaultexperiences
 * @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-appclipdefaultexperiences-_id_
 */
async function saveAppClipExperience(
  client: AppleReleaseClient,
  appClipWrite: AppClipWrite,
): Promise<void> {
  const { plannedAppClip, liveExperience } = appClipWrite;
  const liveExperienceResource = liveExperience.experience;
  const plannedAction = plannedAppClip.action;
  let experienceId: string;
  const hasLiveExperience = liveExperienceResource != null;

  if (hasLiveExperience) {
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
    await saveExperienceLocalization(client, experienceId, locale, {
      subtitle: plannedLocalization.subtitle,
      liveLocalization: liveExperience.localizations.get(locale) ?? null,
    });
  }
}

/**
 * Creates a missing localization or updates a changed subtitle.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-appclipdefaultexperiencelocalizations
 * @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-appclipdefaultexperiencelocalizations-_id_
 */
async function saveExperienceLocalization(
  client: AppleReleaseClient,
  experienceId: string,
  locale: string,
  localizationWrite: { subtitle: string; liveLocalization: AppleResource | null },
): Promise<void> {
  const { subtitle, liveLocalization } = localizationWrite;
  const hasLiveLocalization = liveLocalization != null;

  if (hasLiveLocalization) {
    const isSubtitleChanged = subtitle != pickAttribute(liveLocalization, 'subtitle');

    if (isSubtitleChanged) {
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
