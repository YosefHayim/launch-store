// Reads the names in a .env file, and never a line of a secret. When it is not clear where a
// value ends, every line after it is left out.

import { isName, splitAtSpaces } from '#src/migrate/setup-words';

const QUOTES = ['"', "'"];

/** A value without quotes around it may go on on the next line when it holds one of these. */
const UNCLEAR_MARKS = ['"', "'", '`', '\\', '<<'];

interface EnvironmentNames {
  names: string[];
  /** True when a name was skipped or reading stopped early. */
  mayMissNames: boolean;
}

interface NamedValue {
  name: string;
  valueStart: string;
}

type ValueEnd = 'ends on this line' | 'goes on' | 'unclear';

export function readEnvironmentNames(environmentFile: string): EnvironmentNames {
  const names: string[] = [];
  let openQuote: string | null = null;
  let hasSkippedName = false;

  for (const fileLine of environmentFile.split('\n')) {
    // trim also drops the invisible byte order mark that some Windows editors put first.
    const line = fileLine.trim();
    let valueEnd: ValueEnd;

    if (openQuote != null) {
      valueEnd = findQuotedValueEnd(line, openQuote);
    } else {
      if (line == '' || line.startsWith('#')) {
        continue;
      }

      const namedValue = readNamedValue(line);

      if (namedValue == null) {
        return { names, mayMissNames: true };
      }

      const { name, valueStart } = namedValue;
      const [textBeforeComment = ''] = valueStart.split('#');
      const valueBeforeComment = textBeforeComment.trim();

      // The last line of a base64 secret looks the same: letters, then = or ==.
      if (valueBeforeComment == '' || valueBeforeComment == '=') {
        hasSkippedName = true;

        continue;
      }

      names.push(name);

      const firstCharacter = valueStart.charAt(0);

      if (QUOTES.includes(firstCharacter)) {
        openQuote = firstCharacter;
        valueEnd = findQuotedValueEnd(valueStart.slice(1), openQuote);
      } else {
        valueEnd = findBareValueEnd(valueStart);
      }
    }

    if (valueEnd == 'unclear') {
      return { names, mayMissNames: true };
    }

    if (valueEnd == 'ends on this line') {
      openQuote = null;
    }
  }

  return { names, mayMissNames: hasSkippedName || openQuote != null };
}

/** Reads KEY=value and export KEY=value, or returns null for any other line. */
function readNamedValue(line: string): NamedValue | null {
  const equalsPosition = line.indexOf('=');

  if (equalsPosition == -1) {
    return null;
  }

  const wordsBeforeEquals = splitAtSpaces(line.slice(0, equalsPosition));

  if (wordsBeforeEquals.length == 2 && wordsBeforeEquals[0] == 'export') {
    wordsBeforeEquals.shift();
  }

  const [name, extraWord] = wordsBeforeEquals;

  if (name == null || extraWord != null || !isName(name)) {
    return null;
  }

  return { name, valueStart: line.slice(equalsPosition + 1).trim() };
}

function findQuotedValueEnd(quotedText: string, quote: string): ValueEnd {
  // Some readers end the value at \' and others read on.
  if (quote == "'" && quotedText.includes("\\'")) {
    return 'unclear';
  }

  // The same goes for \\" in double quotes.
  if (quote == '"' && quotedText.includes('\\\\"')) {
    return 'unclear';
  }

  const closingPosition = findClosingQuote(quotedText, quote);

  if (closingPosition == null) {
    return 'goes on';
  }

  const textAfterQuote = quotedText.slice(closingPosition + 1).trim();

  if (textAfterQuote == '' || textAfterQuote.startsWith('#')) {
    return 'ends on this line';
  }

  return 'unclear';
}

/** The place of the first quote that has no backslash of its own, or null. */
function findClosingQuote(quotedText: string, quote: string): number | null {
  let isAfterBackslash = false;

  for (const [position, character] of quotedText.split('').entries()) {
    if (isAfterBackslash) {
      isAfterBackslash = false;
    } else if (character == '\\') {
      isAfterBackslash = true;
    } else if (character == quote) {
      return position;
    }
  }

  return null;
}

function findBareValueEnd(valueStart: string): ValueEnd {
  const [valueWithoutComment = ''] = valueStart.split(' #');
  const hasUnclearMark = UNCLEAR_MARKS.some(function isInValue(mark) {
    return valueWithoutComment.includes(mark);
  });

  if (hasUnclearMark) {
    return 'unclear';
  }

  return 'ends on this line';
}
