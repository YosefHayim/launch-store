import type { AndroidAppSettings } from '#src/settings/android-app';
import type { AppReleaseType, IosAppSettings } from '#src/settings/ios-app';
import type { CliUi, PromptOption } from '#src/cli/ui';

const RELEASE_CHOICES: PromptOption[] = [
  { value: 'afterApproval', label: 'Yes', hint: 'recommended' },
  { value: 'manual', label: 'No, release manually' },
];

export async function askIosRelease(ui: CliUi, iosApp: IosAppSettings): Promise<IosAppSettings> {
  const version = await ui.askQuestion('iOS version (like 1.0.0)', iosApp.version);
  const buildNumber = await ui.askQuestion(
    'iOS build number',
    String(iosApp.buildNumber),
    findWholeNumberProblem,
  );
  const scheme = await ui.askQuestion('Xcode scheme', iosApp.scheme);
  const releaseChoice = await ui.select(
    'Release after App Store approval?',
    RELEASE_CHOICES,
    iosApp.releaseType ?? 'afterApproval',
  );

  return {
    ...iosApp,
    version,
    buildNumber: Number(buildNumber),
    scheme,
    releaseType: parseReleaseTypeChoice(releaseChoice),
  };
}

export async function askAndroidRelease(
  ui: CliUi,
  androidApp: AndroidAppSettings,
): Promise<AndroidAppSettings> {
  const version = await ui.askQuestion('Android version name (like 1.0.0)', androidApp.version);
  const versionCode = await ui.askQuestion(
    'Android version code',
    String(androidApp.versionCode),
    findWholeNumberProblem,
  );
  const track = await ui.askQuestion(
    'Play track (production, beta, alpha, or internal)',
    androidApp.track,
  );
  const releaseNotes: Record<string, string> = { ...androidApp.releaseNotes };
  const notes = await ui.askOptionalQuestion(
    'Release notes for en-US (optional, Enter skips)',
    releaseNotes['en-US'] ?? null,
  );
  let savedRolloutFraction: string | null = null;

  if (androidApp.rolloutFraction != null) {
    savedRolloutFraction = String(androidApp.rolloutFraction);
  }

  const rolloutFraction = await ui.askOptionalQuestion(
    'Staged rollout fraction, between 0 and 1 (optional, Enter releases to everyone)',
    savedRolloutFraction,
    findFractionProblem,
  );
  const changedApp: AndroidAppSettings = {
    ...androidApp,
    version,
    versionCode: Number(versionCode),
    track,
  };

  if (notes != null) {
    releaseNotes['en-US'] = notes;
  } else {
    delete releaseNotes['en-US'];
  }

  if (Object.keys(releaseNotes).length > 0) {
    changedApp.releaseNotes = releaseNotes;
  } else {
    delete changedApp.releaseNotes;
  }

  if (rolloutFraction != null) {
    changedApp.rolloutFraction = Number(rolloutFraction);
  } else {
    delete changedApp.rolloutFraction;
  }

  return changedApp;
}

function findWholeNumberProblem(answer: string): string | null {
  const parsedNumber = Number(answer);
  const isWholeNumberAboveZero = Number.isInteger(parsedNumber) && parsedNumber > 0;

  if (!isWholeNumberAboveZero) {
    return 'Type a whole number above 0.';
  }

  return null;
}

function findFractionProblem(answer: string): string | null {
  const fraction = Number(answer);
  const isFractionBetweenZeroAndOne = Number.isFinite(fraction) && fraction > 0 && fraction < 1;

  if (!isFractionBetweenZeroAndOne) {
    return 'Type a number between 0 and 1, such as 0.1 for 10%.';
  }

  return null;
}

function parseReleaseTypeChoice(choice: string): AppReleaseType {
  if (choice == 'manual') {
    return 'manual';
  }

  return 'afterApproval';
}
