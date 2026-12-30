// Saves one translated text, such as the subtitle of an App Clip in French.

import type { AppleRequestClient } from '#src/apple/connection/client';

/** What the text belongs to, such as the app info of a store listing. */
export interface LocalizationParent {
  relationshipName: string;
  type: string;
  id: string;
}

interface LocalizationWrite {
  /** The App Store Connect resource type, which is also the last part of its address. */
  type: string;
  /** Set only for types that live under another version of the API, such as APPLE_API_V2. */
  apiRoot?: string;
  locale: string;
  /** The translation App Store Connect has now, or null when it has none in this language. */
  liveLocalization: { id: string } | null;
  attributes: Record<string, unknown>;
  parent: LocalizationParent;
}

/** Updates the translation Apple has, or adds the language when Apple does not have it yet. */
export async function saveAppleLocalization(
  client: AppleRequestClient,
  { type, apiRoot = '', locale, liveLocalization, attributes, parent }: LocalizationWrite,
): Promise<void> {
  if (liveLocalization != null) {
    await client.request('PATCH', `${apiRoot}/${type}/${liveLocalization.id}`, {
      data: { type, id: liveLocalization.id, attributes },
    });

    return;
  }

  await client.request('POST', `${apiRoot}/${type}`, {
    data: {
      type,
      attributes: { ...attributes, locale },
      relationships: {
        [parent.relationshipName]: { data: { type: parent.type, id: parent.id } },
      },
    },
  });
}
