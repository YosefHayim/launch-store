// What the launch commands share when they read the words and flags after their name.

import type { Platform } from '#src/settings/launch-settings';

export function usageError(message: string): Error {
  return Object.assign(new Error(message), { usage: true });
}

/** @see https://nodejs.org/api/errors.html#err_parse_args_unknown_option */
export function isUsageError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }

  const isWrongWord = 'usage' in error && error.usage == true;
  const isWrongFlag = 'code' in error && String(error.code).startsWith('ERR_PARSE_ARGS_');

  return isWrongWord || isWrongFlag;
}

export function rejectExtraWords(words: readonly string[], expectedWordCount: number): void {
  const extraWord = words[expectedWordCount];

  if (extraWord != null) {
    throw usageError(`Unexpected word ${extraWord}. Put text with spaces in quotes.`);
  }
}

export function parsePlatformFlag(platform: string | undefined): Platform | undefined {
  switch (platform) {
    case undefined:
    case 'ios':
    case 'android':
      return platform;
    default:
      throw usageError('--platform needs ios or android.');
  }
}

/** For a command that works on one store at a time. */
export function requirePlatformFlag(platformFlag: string | undefined): Platform {
  const platform = parsePlatformFlag(platformFlag);

  if (platform == null) {
    throw usageError('Choose a store: add --platform ios or --platform android.');
  }

  return platform;
}

export function parseVersionCodeFlag(versionCode: string | undefined): string | undefined {
  if (versionCode == null || isOnlyDigits(versionCode)) {
    return versionCode;
  }

  throw usageError('--version-code needs a whole number.');
}

function isOnlyDigits(versionCode: string): boolean {
  if (versionCode.length == 0) {
    return false;
  }

  return [...versionCode].every(function isDigit(character) {
    return character >= '0' && character <= '9';
  });
}
