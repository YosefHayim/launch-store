import { pickAttribute, type AppleResource } from '#src/apple/documents';
import type { ManualBlocker } from '#src/preflight/manual-blockers';
import { joinChangedFields, type StoreChange } from '#src/store-sync/store-surface';
import type { GameCenterKind, LiveGameCenterResource } from '#src/apple/game-center/live-state';
import { APPLE_GAME_CENTER_LABEL } from '#src/apple/game-center/settings';

const GAME_CENTER_DOC_URL =
  'https://developer.apple.com/documentation/appstoreconnectapi/gamecenterversionstate';

/**
 * The version states in which the text can still change; see GAME_CENTER_DOC_URL. Game Center has
 * no METADATA_REJECTED or INVALID_BINARY, so the list is shorter than the one of an app version.
 */
const EDITABLE_GAME_CENTER_STATES = ['PREPARE_FOR_SUBMISSION', 'DEVELOPER_REJECTED', 'REJECTED'];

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
  manualBlockers: ManualBlocker[];
}

/**
 * Adds the changes of one achievement or leaderboard to the plan and returns its write, or null
 * when there is nothing to send. An archived one, or one whose text must change while Apple
 * reviews it, adds a manual step instead.
 */
export function planResourceWrite({
  kind,
  planned,
  live,
  changes,
  manualBlockers,
}: PlanResourceWriteOptions): GameCenterResourceWrite | null {
  const resourceLabel = `${kind.settingsKey}.${planned.vendorIdentifier}`;

  if (live?.resource.attributes?.['archived'] == true) {
    manualBlockers.push({
      code: 'APPLE_GAME_CENTER_ARCHIVED',
      store: 'apple',
      label: `The Game Center ${kind.displayName} "${planned.vendorIdentifier}" is archived`,
      detail: `launch sends nothing for it. Unarchive it in App Store Connect or remove it from ${APPLE_GAME_CENTER_LABEL}.`,
      url: 'https://appstoreconnect.apple.com/apps',
      source: GAME_CENTER_DOC_URL,
      leavesOut: 'item',
    });

    return null;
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
  const canEditVersion = EDITABLE_GAME_CENTER_STATES.some(
    function isLiveVersionState(editableStatus) {
      return editableStatus == liveVersionStatus;
    },
  );
  const needsVersionChange = live != null && localizationChanges.length > 0;
  const isLockedVersion = needsVersionChange && !canEditVersion && !isReleasedVersion;

  if (isLockedVersion) {
    const changedFields = joinChangedFields([...attributeChanges, ...localizationChanges]);

    manualBlockers.push({
      code: 'APPLE_GAME_CENTER_LOCKED',
      store: 'apple',
      label: `The Game Center ${kind.displayName} "${planned.vendorIdentifier}" is locked`,
      detail: `Its version is ${String(liveVersionStatus)}. Wait until Apple finishes its review, then run launch sync again. Not sent: ${changedFields}.`,
      url: 'https://appstoreconnect.apple.com/apps',
      source: GAME_CENTER_DOC_URL,
      leavesOut: 'item',
    });

    return null;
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
