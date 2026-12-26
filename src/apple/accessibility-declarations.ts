// App Store accessibility labels that launch keeps in line with ios.accessibility in
// launch.config.ts. Each device family lists the features the app supports; the
// features left out are published as not supported. Families left out stay as they are.

import { findApp } from '#src/apple/apps';
import { pickCreatedResource, pickResources, type AppleResource } from '#src/apple/documents';
import type { AppleRequestClient } from '#src/apple/client';
import type { LaunchSettings } from '#src/settings/launch-settings';
import type {
  CapturedStoreSettings,
  StoreAccess,
  StoreChange,
  StoreSurface,
  SurfacePlan,
} from '#src/store-sync/store-surface';
import { requireChoice, requireStringLists } from '#src/unknown-fields';

const APPLE_ACCESSIBILITY_LABEL = 'ios.accessibility';

const SUPPORTED = 'supported';
const NOT_SUPPORTED = 'not supported';

/** @see https://developer.apple.com/documentation/appstoreconnectapi/devicefamily */
const APPLE_DEVICE_FAMILIES = [
  'IPHONE',
  'IPAD',
  'APPLE_TV',
  'APPLE_WATCH',
  'MAC',
  'VISION',
] as const;

/** @see https://developer.apple.com/documentation/appstoreconnectapi/accessibilitydeclaration/attributes-data.dictionary */
const ACCESSIBILITY_FEATURES = [
  'supportsAudioDescriptions',
  'supportsCaptions',
  'supportsDarkInterface',
  'supportsDifferentiateWithoutColorAlone',
  'supportsLargerText',
  'supportsReducedMotion',
  'supportsSufficientContrast',
  'supportsVoiceControl',
  'supportsVoiceover',
] as const;

export type AppleDeviceFamily = (typeof APPLE_DEVICE_FAMILIES)[number];

export type AccessibilityFeature = (typeof ACCESSIBILITY_FEATURES)[number];

/** The accessibility features the app supports, per device family. */
export type AppleAccessibility = { [family in AppleDeviceFamily]?: AccessibilityFeature[] };

/** A device family whose published declaration differs from the plan. */
interface PlannedFamily {
  family: AppleDeviceFamily;
  plannedFeatures: AccessibilityFeature[];
}

/** The draft and published declaration of one device family, as App Store Connect holds them. */
interface FamilyDeclarations {
  draft: AppleResource | null;
  published: AppleResource | null;
}

export function parseAppleAccessibility(candidate: unknown): AppleAccessibility | null {
  if (candidate == null) {
    return null;
  }

  const featureLists = requireStringLists(candidate, APPLE_ACCESSIBILITY_LABEL);
  const accessibility: AppleAccessibility = {};

  for (const [familyName, featureNames] of Object.entries(featureLists)) {
    const family = requireChoice(
      familyName,
      APPLE_DEVICE_FAMILIES,
      `${APPLE_ACCESSIBILITY_LABEL} device family ${familyName}`,
    );

    accessibility[family] = featureNames.map(function requireAccessibilityFeature(featureName) {
      return requireChoice(
        featureName,
        ACCESSIBILITY_FEATURES,
        `${APPLE_ACCESSIBILITY_LABEL}.${family} feature ${featureName}`,
      );
    });
  }

  return accessibility;
}

export const appleAccessibilitySurface: StoreSurface = {
  name: 'accessibility',
  store: 'apple',
  planChanges: planAppleAccessibility,
  captureLiveSettings: captureAppleAccessibility,
};

async function planAppleAccessibility(
  settings: LaunchSettings,
  storeAccess: StoreAccess,
): Promise<SurfacePlan | null> {
  const iosApp = settings.ios;

  if (iosApp == null) {
    return null;
  }

  const plannedAccessibility = iosApp.accessibility;

  if (plannedAccessibility == null) {
    return null;
  }

  const client = await storeAccess.getAppleClient();
  const appleApp = await findApp(client, iosApp.bundleId);
  const liveDeclarations = await listFamilyDeclarations(client, appleApp.id);
  const changes: StoreChange[] = [];
  const changedFamilies: PlannedFamily[] = [];

  for (const family of APPLE_DEVICE_FAMILIES) {
    const plannedFeatures = plannedAccessibility[family];

    if (plannedFeatures == null) {
      continue;
    }

    const published = liveDeclarations.get(family)?.published ?? null;
    const familyChanges = listFeatureChanges(family, plannedFeatures, published);

    if (familyChanges.length > 0) {
      changes.push(...familyChanges);
      changedFamilies.push({ family, plannedFeatures });
    }
  }

  async function applyChanges(): Promise<void> {
    for (const changedFamily of changedFamilies) {
      const draft = liveDeclarations.get(changedFamily.family)?.draft ?? null;

      // biome-ignore lint/performance/noAwaitInLoops: one device family at a time keeps a failure easy to trace.
      await publishDeclaration({ client, appId: appleApp.id, changedFamily, draft });
    }
  }

  return {
    surface: appleAccessibilitySurface.name,
    store: appleAccessibilitySurface.store,
    changes,
    manualBlockers: [],
    applyChanges,
  };
}

/** Reads the published declaration of every device family. */
async function captureAppleAccessibility(
  settings: LaunchSettings,
  storeAccess: StoreAccess,
): Promise<CapturedStoreSettings> {
  const iosApp = settings.ios;

  if (iosApp == null) {
    throw new Error(
      'launch.config.ts has no ios app, so there are no accessibility labels to save.',
    );
  }

  const client = await storeAccess.getAppleClient();
  const appleApp = await findApp(client, iosApp.bundleId);
  const liveDeclarations = await listFamilyDeclarations(client, appleApp.id);
  const accessibility: AppleAccessibility = {};

  for (const [family, declarations] of liveDeclarations) {
    if (declarations.published != null) {
      accessibility[family] = listSupportedFeatures(declarations.published);
    }
  }

  return { ios: { accessibility } };
}

/** One change per feature whose published answer differs from the plan; every feature when nothing is published. */
function listFeatureChanges(
  family: AppleDeviceFamily,
  plannedFeatures: readonly AccessibilityFeature[],
  published: AppleResource | null,
): StoreChange[] {
  const liveFeatures = listSupportedFeatures(published);
  const changes: StoreChange[] = [];

  for (const feature of ACCESSIBILITY_FEATURES) {
    const planned = pickSupportLabel(plannedFeatures.includes(feature));
    let live: string | null = null;

    if (published != null) {
      live = pickSupportLabel(liveFeatures.includes(feature));
    }

    if (live != planned) {
      changes.push({ field: `${family}.${feature}`, live, planned });
    }
  }

  return changes;
}

function listSupportedFeatures(declaration: AppleResource | null): AccessibilityFeature[] {
  return ACCESSIBILITY_FEATURES.filter(function isSupportedFeature(feature) {
    return declaration?.attributes?.[feature] == true;
  });
}

function pickSupportLabel(isSupported: boolean): string {
  if (isSupported) {
    return SUPPORTED;
  }

  return NOT_SUPPORTED;
}

/**
 * The draft and published declaration of each device family. Replaced ones are left out.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-accessibilitydeclarations
 */
async function listFamilyDeclarations(
  client: AppleRequestClient,
  appId: string,
): Promise<Map<AppleDeviceFamily, FamilyDeclarations>> {
  // Each family has at most one draft and one published declaration, so one page holds them all.
  const declarationsDocument = await client.request(
    'GET',
    `/apps/${appId}/accessibilityDeclarations?filter[state]=DRAFT,PUBLISHED&fields[accessibilityDeclarations]=deviceFamily,state,${ACCESSIBILITY_FEATURES.join(',')}&limit=200`,
  );
  const familyDeclarations = new Map<AppleDeviceFamily, FamilyDeclarations>();

  for (const declaration of pickResources(declarationsDocument)) {
    const familyName = declaration.attributes?.['deviceFamily'];
    const family = APPLE_DEVICE_FAMILIES.find(function isDeclaredFamily(knownFamily) {
      return knownFamily == familyName;
    });

    if (family == null) {
      continue;
    }

    const declarations = familyDeclarations.get(family) ?? { draft: null, published: null };
    const declarationStatus = declaration.attributes?.['state'];

    switch (declarationStatus) {
      case 'DRAFT':
        declarations.draft = declaration;
        break;
      case 'PUBLISHED':
        declarations.published = declaration;
        break;
    }

    familyDeclarations.set(family, declarations);
  }

  return familyDeclarations;
}

interface PublishDeclarationOptions {
  client: AppleRequestClient;
  appId: string;
  changedFamily: PlannedFamily;
  draft: AppleResource | null;
}

/**
 * Writes every feature answer into the family's draft, creating the draft when there is none, then publishes it.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/post-v1-accessibilitydeclarations
 * @see https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-accessibilitydeclarations-_id_
 */
async function publishDeclaration({
  client,
  appId,
  changedFamily,
  draft,
}: PublishDeclarationOptions): Promise<void> {
  const featureAnswers: Record<string, boolean> = {};

  for (const feature of ACCESSIBILITY_FEATURES) {
    featureAnswers[feature] = changedFamily.plannedFeatures.includes(feature);
  }

  if (draft != null) {
    await client.request('PATCH', `/accessibilityDeclarations/${draft.id}`, {
      data: {
        type: 'accessibilityDeclarations',
        id: draft.id,
        attributes: { ...featureAnswers, publish: true },
      },
    });

    return;
  }

  // A new declaration starts as a draft; publish is only accepted on update.
  const createdDocument = await client.request('POST', '/accessibilityDeclarations', {
    data: {
      type: 'accessibilityDeclarations',
      attributes: { deviceFamily: changedFamily.family, ...featureAnswers },
      relationships: { app: { data: { type: 'apps', id: appId } } },
    },
  });
  const createdDeclaration = pickCreatedResource(createdDocument);

  await client.request('PATCH', `/accessibilityDeclarations/${createdDeclaration.id}`, {
    data: {
      type: 'accessibilityDeclarations',
      id: createdDeclaration.id,
      attributes: { publish: true },
    },
  });
}
