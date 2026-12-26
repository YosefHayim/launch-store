import { pickAttribute, type AppleResource } from '#src/apple/documents';
import type { StoreChange } from '#src/store-sync/store-surface';
import type { GameCenterKind, LiveGameCenterResource } from '#src/apple/game-center/live-state';
import { APPLE_GAME_CENTER_LABEL } from '#src/apple/game-center/settings';

/**
 * The version states in which the text can still change.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/gamecenterversionstate
 */
const EDITABLE_VERSION_STATES = ['PREPARE_FOR_SUBMISSION', 'DEVELOPER_REJECTED', 'REJECTED'];

/** The version states after which changed text needs a new version. */
const RELEASED_VERSION_STATES = ['LIVE', 'REPLACED_WITH_NEW_VERSION'];

type GameCenterAttribute = string | number | boolean;

export type GameCenterAttributes = Record<string, GameCenterAttribute>;

/** The text fields of one locale, keyed by their App Store Connect names. */
export type GameCenterLocaleFields = Record<string, string>;

export type GameCenterLocales = Record<string, GameCenterLocaleFields>;

/** One achievement or leaderboard from the settings, in App Store Connect field names. */
export interface PlannedGameCenterResource {
  vendorIdentifier: string;
  attributes: GameCenterAttributes;
  localizations: GameCenterLocales;
}

/** One achievement or leaderboard to create or update. */
export interface GameCenterResourceWrite {
  kind: GameCenterKind;
  planned: PlannedGameCenterResource;
  live: LiveGameCenterResource | null;
  createsVersion: boolean;
}

interface PlanResourceWriteOptions {
  kind: GameCenterKind;
  planned: PlannedGameCenterResource;
  live: LiveGameCenterResource | null;
  changes: StoreChange[];
}

/**
 * Adds the changes of one achievement or leaderboard to the plan and returns its write, or null
 * when nothing changed. It stops the plan when the text must change while Apple reviews it.
 */
export function planResourceWrite({
  kind,
  planned,
  live,
  changes,
}: PlanResourceWriteOptions): GameCenterResourceWrite | null {
  const resourceLabel = `${kind.settingsKey}.${planned.vendorIdentifier}`;

  if (live?.resource.attributes?.['archived'] == true) {
    throw new Error(
      `The Game Center ${kind.displayName} "${planned.vendorIdentifier}" is archived. Unarchive it in App Store Connect or remove it from ${APPLE_GAME_CENTER_LABEL}, then run sync again.`,
    );
  }

  const attributeChanges = listChangedAttributeNames(
    planned.attributes,
    live?.resource ?? null,
  ).map(function createAttributeChange(attributeName) {
    return {
      field: `${resourceLabel}.${attributeName}`,
      live: pickLiveAttribute(live?.resource ?? null, attributeName),
      planned: String(planned.attributes[attributeName]),
    };
  });
  const localizationChanges: StoreChange[] = [];

  for (const [locale, plannedFields] of Object.entries(planned.localizations)) {
    const liveLocalization = live?.localizations.get(locale) ?? null;

    for (const fieldName of listChangedLocaleFieldNames(plannedFields, liveLocalization)) {
      localizationChanges.push({
        field: `${resourceLabel}.localizations.${locale}.${fieldName}`,
        live: pickAttribute(liveLocalization, fieldName),
        planned: String(plannedFields[fieldName]),
      });
    }
  }

  const hasNoChanges = attributeChanges.length == 0 && localizationChanges.length == 0;

  if (hasNoChanges) {
    return null;
  }

  const liveVersionStatus = pickAttribute(live?.version, 'state');
  const isReleasedVersion =
    live?.version == null ||
    RELEASED_VERSION_STATES.some(function isLiveVersionState(releasedStatus) {
      return releasedStatus == liveVersionStatus;
    });
  const canEditVersion = EDITABLE_VERSION_STATES.some(function isLiveVersionState(editableStatus) {
    return editableStatus == liveVersionStatus;
  });
  const needsVersionChange = live != null && localizationChanges.length > 0;
  const isLockedVersion = needsVersionChange && !canEditVersion && !isReleasedVersion;

  if (isLockedVersion) {
    throw new Error(
      `The Game Center ${kind.displayName} "${planned.vendorIdentifier}" has a version that is ${String(liveVersionStatus)}. Wait until Apple finishes its review, then run sync again.`,
    );
  }

  changes.push(...attributeChanges, ...localizationChanges);

  return { kind, planned, live, createsVersion: needsVersionChange && isReleasedVersion };
}

/** A live attribute as the text a plan shows, or null when it is missing. */
function pickLiveAttribute(
  liveResource: AppleResource | null,
  attributeName: string,
): string | null {
  const liveAttribute = liveResource?.attributes?.[attributeName];
  const isShownAttribute =
    typeof liveAttribute == 'string' ||
    typeof liveAttribute == 'number' ||
    typeof liveAttribute == 'boolean';

  if (!isShownAttribute) {
    return null;
  }

  return String(liveAttribute);
}

export function listChangedAttributeNames(
  plannedAttributes: GameCenterAttributes,
  liveResource: AppleResource | null,
): string[] {
  return Object.keys(plannedAttributes).filter(function isChangedAttribute(attributeName) {
    return (
      String(plannedAttributes[attributeName]) != pickLiveAttribute(liveResource, attributeName)
    );
  });
}

export function listChangedLocaleFieldNames(
  plannedFields: GameCenterLocaleFields,
  liveLocalization: AppleResource | null,
): string[] {
  return Object.keys(plannedFields).filter(function isChangedLocaleField(fieldName) {
    return plannedFields[fieldName] != pickAttribute(liveLocalization, fieldName);
  });
}
