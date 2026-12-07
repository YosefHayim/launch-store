// Reads an Expo EAS setup (eas.json, credentials.json, app.json) into Launch settings and
// notes. It keeps names, paths, and the key alias only: passwords and env values are never kept.
// @see https://docs.expo.dev/eas/json/
// @see https://docs.expo.dev/app-signing/local-credentials/
// @see https://docs.expo.dev/versions/latest/config/app/
// @see https://docs.expo.dev/build-reference/app-versions/

import { basename, join } from 'node:path';

import { safeName } from '#src/cli/init';
import {
  loadOptionalFile,
  type MigratedSetup,
  type MigrationNote,
} from '#src/migrate/migrated-setup';
import type {
  AndroidAppSettings,
  IosAppSettings,
  LaunchSettings,
} from '#src/settings/launch-settings';
import { parseDocument, pickFields, pickString, requireFields } from '#src/unknown-fields';

const PLAY_TRACKS = ['production', 'beta', 'alpha', 'internal'];

export async function loadEasSetup(projectFolder: string): Promise<MigratedSetup> {
  const easFile = await loadOptionalFile(join(projectFolder, 'eas.json'));
  const hasNoEasFile = easFile == null;

  if (hasNoEasFile) {
    throw new Error(
      `No eas.json in ${projectFolder}. Run launch migrate eas from the Expo project folder.`,
    );
  }

  const easFields = requireFields(parseDocument(easFile, 'eas.json'), 'eas.json');
  const playTrack = pickProductionPlayTrack(easFields);
  const easVersionSource = pickString(pickFields(easFields['cli']) ?? {}, 'appVersionSource');
  const isLocalVersionSource = easVersionSource == 'local';
  const notes: MigrationNote[] = [
    ...listVersionSourceNotes(easVersionSource),
    ...listBuildProfileNotes(easFields, isLocalVersionSource),
    ...listSubmitProfileNotes(easFields),
    ...(await listCredentialsNotes(projectFolder)),
  ];
  const expoFields = await loadExpoFields(projectFolder, notes);
  const settings = createEasLaunchSettings(projectFolder, expoFields, playTrack);

  if (isLocalVersionSource) {
    settings.appVersionSource = 'local';
  }

  notes.push({
    level: 'info',
    message: 'EAS builds in the cloud; launch upload builds on this Mac with Xcode and Gradle.',
  });

  return { settings, notes };
}

function listVersionSourceNotes(easVersionSource: string | null): MigrationNote[] {
  switch (easVersionSource) {
    case 'remote':
      return [
        {
          level: 'mapped',
          message:
            'cli.appVersionSource is remote: launch upload takes the next build number and version code from App Store Connect and Play, never below the numbers in launch.config.ts.',
        },
      ];
    case 'local':
      return [
        {
          level: 'mapped',
          message:
            'cli.appVersionSource is local: appVersionSource is local in launch.config.ts, so launch upload uses ios.buildNumber and android.versionCode as written.',
        },
      ];
    default:
      return [];
  }
}

function listBuildProfileNotes(
  easFields: Record<string, unknown>,
  isLocalVersionSource: boolean,
): MigrationNote[] {
  const buildProfiles = pickFields(easFields['build']);
  const hasBuildProfiles = buildProfiles != null;

  if (!hasBuildProfiles) {
    return [];
  }

  const notes: MigrationNote[] = [];

  for (const [profileName, profileCandidate] of Object.entries(buildProfiles)) {
    const profileFields = pickFields(profileCandidate);
    const hasProfileFields = profileFields != null;

    if (!hasProfileFields) {
      continue;
    }

    notes.push({
      level: 'mapped',
      message: `Build profile ${profileName}: launch upload builds it locally.`,
    });

    const environmentFields = pickFields(profileFields['env']);
    const hasEnvironmentFields = environmentFields != null;

    if (hasEnvironmentFields) {
      const environmentNames = Object.keys(environmentFields).join(', ');

      notes.push({
        level: 'manual',
        message: `Build profile ${profileName} sets ${environmentNames}. Values were not copied; set them in your shell or CI.`,
      });
    }

    const channel = pickString(profileFields, 'channel');
    const hasChannel = channel != null;

    if (hasChannel) {
      notes.push({
        level: 'manual',
        message: `Build profile ${profileName} uses EAS Update channel ${channel}. Launch has no over-the-air updates; keep EAS Update for that.`,
      });
    }

    const isInternalDistribution = pickString(profileFields, 'distribution') == 'internal';

    if (isInternalDistribution) {
      notes.push({
        level: 'manual',
        message: `Build profile ${profileName} is for internal distribution. Register test devices with launch credentials devices register, or share Android builds with launch share.`,
      });
    }

    const isDevelopmentClient = profileFields['developmentClient'] == true;

    if (isDevelopmentClient) {
      notes.push({
        level: 'skipped',
        message: `Build profile ${profileName} builds a development client, which is not a store build.`,
      });
    }

    const hasAutoIncrement = profileFields['autoIncrement'] != null;
    const isRaisedByHand = hasAutoIncrement && isLocalVersionSource;

    if (isRaisedByHand) {
      notes.push({
        level: 'manual',
        message: `Build profile ${profileName} uses autoIncrement. With appVersionSource local, Launch does not raise numbers; raise ios.buildNumber and android.versionCode before each upload.`,
      });
    }

    const isRaisedByLaunch = hasAutoIncrement && !isLocalVersionSource;

    if (isRaisedByLaunch) {
      notes.push({
        level: 'mapped',
        message: `Build profile ${profileName} uses autoIncrement: launch upload takes the next build number and version code from App Store Connect and Play.`,
      });
    }
  }

  return notes;
}

function listSubmitProfileNotes(easFields: Record<string, unknown>): MigrationNote[] {
  const submitProfiles = pickFields(easFields['submit']);
  const hasSubmitProfiles = submitProfiles != null;

  if (!hasSubmitProfiles) {
    return [];
  }

  const notes: MigrationNote[] = [];

  for (const [profileName, profileCandidate] of Object.entries(submitProfiles)) {
    const profileFields = pickFields(profileCandidate);
    const hasProfileFields = profileFields != null;

    if (!hasProfileFields) {
      continue;
    }

    const iosSubmitFields = pickFields(profileFields['ios']);
    const hasIosSubmitFields = iosSubmitFields != null;

    if (hasIosSubmitFields) {
      notes.push({
        level: 'manual',
        message: `Submit profile ${profileName} signs in to Apple with an account. Launch uses an App Store Connect API key instead; save it with launch init.`,
      });
    }

    const androidSubmitFields = pickFields(profileFields['android']);
    const hasAndroidSubmitFields = androidSubmitFields != null;

    if (!hasAndroidSubmitFields) {
      continue;
    }

    const hasServiceAccountKeyPath =
      pickString(androidSubmitFields, 'serviceAccountKeyPath') != null;

    if (hasServiceAccountKeyPath) {
      notes.push({
        level: 'manual',
        message: `Submit profile ${profileName} reads a Play service account key file. Save that key in the macOS keychain with launch init; the file was not copied.`,
      });
    }

    const track = pickString(androidSubmitFields, 'track');
    const isUnknownTrack = track != null && !PLAY_TRACKS.includes(track);

    if (isUnknownTrack) {
      notes.push({
        level: 'manual',
        message: `Submit profile ${profileName} uses the Play track ${track}. Check that android.track in launch.config.ts is the track you release to.`,
      });
    }
  }

  return notes;
}

/** The Play track of the production submit profile, which Launch releases to. */
function pickProductionPlayTrack(easFields: Record<string, unknown>): string | null {
  const productionProfile = pickFields(pickFields(easFields['submit'])?.['production']);
  const androidSubmitFields = pickFields(productionProfile?.['android']);
  const hasAndroidSubmitFields = androidSubmitFields != null;

  if (!hasAndroidSubmitFields) {
    return null;
  }

  return pickString(androidSubmitFields, 'track');
}

// credentials.json holds passwords next to the paths; only the paths and the key alias are read.
async function listCredentialsNotes(projectFolder: string): Promise<MigrationNote[]> {
  const credentialsFile = await loadOptionalFile(join(projectFolder, 'credentials.json'));
  const hasNoCredentialsFile = credentialsFile == null;

  if (hasNoCredentialsFile) {
    return [];
  }

  const credentialsFields = requireFields(
    parseDocument(credentialsFile, 'credentials.json'),
    'credentials.json',
  );
  const notes: MigrationNote[] = [];
  const iosCredentials = pickFields(credentialsFields['ios']);
  const certificatePath = pickOptionalString(
    pickFields(iosCredentials?.['distributionCertificate']),
    'path',
  );
  const hasCertificatePath = certificatePath != null;

  if (hasCertificatePath) {
    notes.push({
      level: 'manual',
      message: `credentials.json points to the certificate ${certificatePath}. Launch keeps signing in the keychain; make a certificate with launch credentials certificates create.`,
    });
  }

  const profilePath = pickOptionalString(iosCredentials, 'provisioningProfilePath');
  const hasProfilePath = profilePath != null;

  if (hasProfilePath) {
    notes.push({
      level: 'manual',
      message: `credentials.json points to the profile ${profilePath}. Make an App Store profile with launch credentials profiles create.`,
    });
  }

  const keystoreFields = pickFields(pickFields(credentialsFields['android'])?.['keystore']);
  const keystorePath = pickOptionalString(keystoreFields, 'keystorePath');
  const hasKeystorePath = keystorePath != null;

  if (hasKeystorePath) {
    const keyAlias = pickOptionalString(keystoreFields, 'keyAlias');

    notes.push({
      level: 'manual',
      message: `credentials.json points to the upload keystore ${keystorePath} (key alias ${String(keyAlias)}). Save it in the keychain with launch credentials keystore import ${keystorePath}; its passwords were not copied.`,
    });
  }

  return notes;
}

async function loadExpoFields(
  projectFolder: string,
  notes: MigrationNote[],
): Promise<Record<string, unknown> | null> {
  const appFile = await loadOptionalFile(join(projectFolder, 'app.json'));
  const hasNoAppFile = appFile == null;

  if (hasNoAppFile) {
    notes.push({
      level: 'manual',
      message:
        'No app.json found. If the app uses app.config.js or app.config.ts, copy the name, bundle ID, package name, and version into launch.config.ts.',
    });

    return null;
  }

  const appFields = requireFields(parseDocument(appFile, 'app.json'), 'app.json');
  const expoFields = pickFields(appFields['expo']) ?? appFields;
  const owner = pickString(expoFields, 'owner');
  const hasOwner = owner != null;

  if (hasOwner) {
    notes.push({ level: 'info', message: `Expo owner ${owner} is not used by Launch.` });
  }

  const hasRuntimeVersion = expoFields['runtimeVersion'] != null;
  const hasUpdates = expoFields['updates'] != null;
  const hasUpdatesSetup = hasRuntimeVersion || hasUpdates;

  if (hasUpdatesSetup) {
    notes.push({
      level: 'info',
      message:
        'app.json sets runtimeVersion or updates for EAS Update; Launch leaves them as they are.',
    });
  }

  const projectId = pickOptionalString(
    pickFields(pickFields(expoFields['extra'])?.['eas']),
    'projectId',
  );
  const hasProjectId = projectId != null;

  if (hasProjectId) {
    notes.push({ level: 'info', message: `EAS project ID ${projectId} is not used by Launch.` });
  }

  return expoFields;
}

function createEasLaunchSettings(
  projectFolder: string,
  expoFields: Record<string, unknown> | null,
  playTrack: string | null,
): LaunchSettings {
  const name = pickOptionalString(expoFields, 'name') ?? basename(projectFolder);
  const version = pickOptionalString(expoFields, 'version') ?? '1.0.0';
  const settings: LaunchSettings = { name, projectPath: '.' };
  const iosFields = pickFields(expoFields?.['ios']);
  const bundleId = pickOptionalString(iosFields, 'bundleIdentifier');
  const hasBundleId = bundleId != null;

  if (hasBundleId) {
    const iosApp: IosAppSettings = {
      name,
      bundleId,
      version,
      buildNumber: pickWholeNumber(iosFields?.['buildNumber']),
      scheme: safeName(name),
      projectPath: '.',
    };

    settings.ios = iosApp;
  }

  const androidFields = pickFields(expoFields?.['android']);
  const packageName = pickOptionalString(androidFields, 'package');
  const hasPackageName = packageName != null;

  if (hasPackageName) {
    const androidApp: AndroidAppSettings = {
      name,
      packageName,
      version,
      versionCode: pickWholeNumber(androidFields?.['versionCode']),
      track: playTrack ?? 'production',
      projectPath: '.',
    };

    settings.android = androidApp;
  }

  const hasNoApp = !hasBundleId && !hasPackageName;

  if (hasNoApp) {
    throw new Error(
      'app.json has no expo.ios.bundleIdentifier or expo.android.package. Add one, or run launch init.',
    );
  }

  return settings;
}

/** A build number from app.json, which may be a string; 1 when it is missing or not a whole number. */
function pickWholeNumber(candidate: unknown): number {
  const buildNumber = Number(candidate);
  const isWholeNumberAboveZero = Number.isInteger(buildNumber) && buildNumber >= 1;

  if (!isWholeNumberAboveZero) {
    return 1;
  }

  return buildNumber;
}

/** A string field of an object that may itself be missing. */
function pickOptionalString(
  fields: Record<string, unknown> | null | undefined,
  name: string,
): string | null {
  const hasNoFields = fields == null;

  if (hasNoFields) {
    return null;
  }

  return pickString(fields, name);
}
